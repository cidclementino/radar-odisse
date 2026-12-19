// Radar Odisse — Cloudflare Worker
//
// Bindings esperados (configurar em wrangler.toml / painel Cloudflare):
//   - KV Namespace `CONCURSOS`       -> id -> Concurso (JSON)
//   - KV Namespace `REVISAO`         -> id -> { candidato_existente, candidato_novo, motivo, criado_em }
//   - KV Namespace `OPORTUNIDADES`   -> id -> Oportunidade (JSON) — aba Terrenos
//   - KV Namespace `CORRETORES`      -> id -> Corretor (JSON) — aba Terrenos
//   - KV Namespace `LICITACOES`      -> id -> Licitação (JSON) — aba Licitações (PNCP)
//   - Variável de ambiente `COLLECT_SECRET` -> string compartilhada com o GitHub Actions
//
// Rotas:
//   GET    /api/concursos          -> lista todos os Concursos (usado pelo front-end estático)
//   GET    /api/revisao            -> lista pendências de revisão manual (página revisao.html)
//   POST   /api/revisao/resolver   -> resolve uma pendência: funde no existente ou cria como concurso próprio
//   POST   /api/concursos/fundir   -> funde dois concursos já cadastrados (seleção manual na página)
//   GET    /api/concursos/:id/site?url=  -> devolve o HTML do site oficial do concurso (só do mesmo domínio)
//   POST   /api/manutencao/reparar -> conserta datas a partir de texto_bruto (Authorization: Bearer <secret>)
//   POST   /api/manutencao/completar -> preenche campos vazios e o acompanhamento de uma leva (idem)
//   POST   /api/collect            -> recebe candidatos brutos de um parser de Concurso (Authorization: Bearer <secret>)
//   PATCH  /api/concursos/:id      -> atualiza status_interno, apelido, datas, link_oficial, campos (sobrescreve promotor/local/prêmio/destinado_a/inscricao) de um Concurso (ex: descartar/restaurar, renomear exibição)
//   DELETE /api/concursos/:id      -> apaga um Concurso e deixa uma lápide (`_ignorado:<id>`) para a coleta não trazê-lo de volta
//   GET    /api/oportunidades      -> lista todas as Oportunidades (Terrenos)
//   GET    /api/corretores         -> lista todos os Corretores (Terrenos)
//   DELETE /api/oportunidades/:id  -> apaga um terreno (captado por engano) e deixa lápide, como nos Concursos
//   POST   /api/collect-terrenos   -> recebe { oportunidades, corretoresCandidatos } de um parser de Terrenos
//   GET    /api/licitacoes         -> lista as Licitações (PNCP)
//   GET    /api/licitacoes/:id     -> o registro inteiro de uma Licitação (com os trechos do termo de referência)
//   GET    /api/licitacoes/:id/pncp?url= -> arquivo ou lista de arquivos do PNCP desta licitação (leitura do TR no painel)
//   PATCH  /api/licitacoes/:id     -> situação e observações de uma Licitação
//   POST   /api/collect-licitacoes -> recebe { licitacoes } da coleta do PNCP, em lotes de até 50 (segredo da coleta)
//   POST   /api/manutencao/limpar-licitacoes -> apaga encerradas antigas e contratadas velhas ou descartadas (idem)
//
// SENHA (nov/2026): todas as rotas exigem `Authorization: Bearer <RADAR_SENHA>` (a senha do painel,
// secret do Worker, como nas outras ferramentas do Odisse) ou `Bearer <COLLECT_SECRET>` (coleta no
// GitHub Actions). Sem RADAR_SENHA configurada, o Worker recusa tudo (falha fechada).
// GET /estado só confere a senha (tela de login).
//
// PROJETOS: o Worker fala com a API do Universo pelo service binding PROJETOS (universo-hub, ponto
// de entrada "Projetos") para criar um projeto a partir de um concurso em acompanhamento:
//   GET  /api/concursos/:id/projeto  -> prévia do que será criado (datas, etapas do PGT, avisos)
//   POST /api/concursos/:id/projeto  -> cria o projeto e marca o concurso como inscrito
//
// NOTA ANTIGA (antes da senha): as rotas PATCH/DELETE de Concursos não exigem
// autenticação, assim como o resto do painel (não há login hoje — ver
// README, seção "Próxima rodada"). Qualquer pessoa com a URL do painel
// pode descartar ou apagar itens. Isso é uma decisão consciente pra manter
// o painel simples enquanto for uso interno de poucas pessoas; se isso
// mudar, vale revisitar (ex: Cloudflare Access na frente do Worker, ou um
// segredo próprio de UI — nunca reaproveitar o COLLECT_SECRET aqui, pois
// ele ficaria exposto no JS público do front-end).

import { classificarConcursos, fundir } from './dedup.js';
import { repararDatas, dataValida } from './datas.js';
import { processarCandidatosCorretor } from './dedup-terrenos.js';
import { patchCorretor, criarCorretorManual, patchOportunidade, criarOportunidadeManual, apagarOportunidade, LAPIDE_TERRENO } from './terrenos.js';
import { planejar, criarProjeto } from './projetos.js';
import { coletarLicitacoes, patchLicitacao, limparLicitacoes, lerLicitacao, arquivoPncp } from './licitacoes.js';
import { WorkerEntrypoint } from 'cloudflare:workers';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

// 'acompanhando' = monitoramento específico: o site oficial é lido e o concurso vai para a página Acompanhamento
const STATUS_VALIDOS = new Set(['monitorando', 'acompanhando', 'inscrito', 'descartado']);

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
  });
}

// FIX (performance): a versão anterior fazia `await kv.get()` um de cada vez,
// dentro do for — com N chaves no KV, isso soma N idas-e-voltas sequenciais
// (e cresce a cada nova captura). Buscar em paralelo por página faz o tempo
// total ficar próximo do tempo da leitura mais lenta, não da soma de todas.
// Lápides de concursos apagados ficam no mesmo KV, com este prefixo; listAll() as deixa de fora.
const PREFIXO_IGNORADO = '_ignorado:';

async function listAll(kv, prefix) {
  const out = [];
  let cursor;
  do {
    const page = await kv.list({ cursor, prefix });
    // sem prefixo, ficam de fora as chaves internas (começam com "_": lápides e a cópia da lista)
    const chaves = prefix ? page.keys : page.keys.filter(k => !k.name.startsWith('_'));
    const valores = await Promise.all(chaves.map(key => kv.get(key.name, 'json')));
    out.push(...valores.filter(Boolean));
    cursor = page.cursor;
  } while (cursor);
  return out;
}

async function handleCollect(request, env) {
  const auth = request.headers.get('Authorization') || '';
  if (auth !== `Bearer ${env.COLLECT_SECRET}`) {
    return json({ error: 'não autorizado' }, 401);
  }

  const candidatos = await request.json();
  if (!Array.isArray(candidatos)) {
    return json({ error: 'payload deve ser um array de Concursos' }, 400);
  }

  const [ativos, ignorados] = await Promise.all([
    listAll(env.CONCURSOS),
    listAll(env.CONCURSOS, PREFIXO_IGNORADO),
  ]);

  // Concursos apagados entram na comparação como se ainda existissem: assim um candidato que é o
  // mesmo concurso (mesmo id, um id já fundido nele ou outra fonte com nome/datas que batem) é
  // reconhecido. Só que, em vez de ser gravado, ele é descartado em silêncio.
  const idsIgnorados = new Set(ignorados.flatMap(c => [c.id, ...(c.ids_fundidos || [])]));
  const deFora = candidatos.filter(c => idsIgnorados.has(c.id));
  const resultado = classificarConcursos([...ativos, ...ignorados], candidatos.filter(c => !idsIgnorados.has(c.id)));
  const ehIgnorado = id => idsIgnorados.has(id);
  const antes = resultado.fundidos.length + resultado.pendentes_revisao.length;
  resultado.fundidos = resultado.fundidos.filter(c => !ehIgnorado(c.id));
  resultado.pendentes_revisao = resultado.pendentes_revisao.filter(p => !ehIgnorado(p.candidato_existente.id));
  const barrados = deFora.length + antes - resultado.fundidos.length - resultado.pendentes_revisao.length;

  // Aplica fusões automáticas
  for (const item of resultado.fundidos) {
    await env.CONCURSOS.put(item.id, JSON.stringify(item));
  }

  // Novos concursos (sem correspondência) entram direto — `apelido` começa
  // igual ao `nome` capturado (ver RADAR.md, seção "Apelido de exibição");
  // só é definido aqui, na criação, porque fundir() nunca deve mexer nele
  // depois (é editável pelo usuário e não pode ser sobrescrito por uma
  // recaptura, mesmo que o `nome` de origem mude).
  for (const item of resultado.novos) {
    const comApelido = { ...item, apelido: item.apelido || item.nome };
    await env.CONCURSOS.put(comApelido.id, JSON.stringify(comApelido));
  }

  // Conflitos vão pra fila de revisão manual, não sobrescrevem nada ainda
  for (const pendencia of resultado.pendentes_revisao) {
    const chave = `${pendencia.candidato_existente.id}__${pendencia.candidato_novo.id}`;
    await env.REVISAO.put(chave, JSON.stringify({ ...pendencia, criado_em: new Date().toISOString() }));
  }

  return json({
    fundidos: resultado.fundidos.length,
    novos: resultado.novos.length,
    pendentes_revisao: resultado.pendentes_revisao.length,
    ignorados_por_terem_sido_apagados: barrados,
  });
}

/**
 * PATCH /api/concursos/:id — atualiza status_interno e/ou apelido de um
 * Concurso. Aceita os dois campos de forma independente (pode mandar só um
 * dos dois) — usado pelos botões "Descartar"/"Restaurar" (status_interno) e
 * pelo campo de edição de apelido no painel de detalhe (ver js/app.js).
 * Não apaga nada do KV — só muda os campos enviados.
 */
async function handlePatchConcurso(request, env, id) {
  const existente = await env.CONCURSOS.get(id, 'json');
  if (!existente) {
    return json({ error: 'concurso não encontrado' }, 404);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'corpo inválido — esperado JSON' }, 400);
  }
  body = body || {};

  if (!['status_interno', 'apelido', 'acompanhamento', 'completar', 'datas', 'link_oficial', 'campos'].some(k => k in body)) {
    return json({ error: 'nada pra atualizar — envie status_interno, apelido, datas, link_oficial, campos, acompanhamento ou completar' }, 400);
  }

  const atualizado = { ...existente, atualizado_em: new Date().toISOString() };

  if ('status_interno' in body) {
    if (!STATUS_VALIDOS.has(body.status_interno)) {
      return json({ error: `status_interno inválido — use um de: ${[...STATUS_VALIDOS].join(', ')}` }, 400);
    }
    atualizado.status_interno = body.status_interno;
  }

  // Site oficial do concurso (link de chamada). Só endereço http(s); null limpa.
  if ('link_oficial' in body) {
    const link = body.link_oficial;
    if (link !== null && !(typeof link === 'string' && /^https?:\/\/[^\s]+$/.test(link.trim()))) {
      return json({ error: 'link_oficial: use uma URL http(s) ou null' }, 400);
    }
    atualizado.link_oficial = link === null ? null : link.trim();
  }

  if ('apelido' in body) {
    const apelido = typeof body.apelido === 'string' ? body.apelido.trim() : '';
    if (!apelido) {
      return json({ error: 'apelido não pode ser vazio — envie o nome original se quiser resetar' }, 400);
    }
    atualizado.apelido = apelido;
  }

  // Correção manual das datas (lápis). Cada campo enviado vira a data dada ou vazio (null).
  // `datas_manuais` impede que a coleta e o conserto automático mexam nelas depois.
  if ('datas' in body) {
    const d = body.datas;
    if (!d || typeof d !== 'object') return json({ error: 'datas deve ser um objeto' }, 400);
    const novas = { ...(atualizado.datas || {}) };
    for (const k of ['inscricao_fim', 'entrega_fim']) {
      if (!(k in d)) continue;
      if (d[k] !== null && !dataValida(d[k])) return json({ error: `${k}: use AAAA-MM-DD ou null` }, 400);
      novas[k] = d[k];
    }
    atualizado.datas = novas;
    atualizado.datas_manuais = true;
  }

  // Correção de campos de texto (diferente de `completar`, que só preenche vazio): SOBRESCREVE o valor.
  // Usado pelo agente quando o parser gravou um valor errado. null limpa o campo.
  if ('campos' in body) {
    const c = body.campos;
    if (!c || typeof c !== 'object' || Array.isArray(c)) return json({ error: 'campos deve ser um objeto' }, 400);
    const textoOuNull = v => v === null || (typeof v === 'string' && v.trim() && v.length < 2000);
    for (const k of ['promotor', 'local_projeto', 'premio', 'destinado_a', 'descricao', 'contratacao']) {
      if (!(k in c)) continue;
      if (!textoOuNull(c[k])) return json({ error: `${k}: use texto (até 2000 caracteres) ou null` }, 400);
      atualizado[k] = c[k] === null ? null : c[k].trim();
    }
    if ('inscricao' in c) {
      const i = c.inscricao;
      if (!i || typeof i !== 'object') return json({ error: 'campos.inscricao deve ser um objeto' }, 400);
      const nova = { ...(atualizado.inscricao || {}) };
      if ('gratuita' in i) {
        if (i.gratuita !== null && typeof i.gratuita !== 'boolean') return json({ error: 'inscricao.gratuita: use true, false ou null' }, 400);
        nova.gratuita = i.gratuita;
      }
      for (const k of ['custo', 'obs']) {
        if (!(k in i)) continue;
        if (!textoOuNull(i[k])) return json({ error: `inscricao.${k}: use texto ou null` }, 400);
        nova[k] = i[k] === null ? null : i[k].trim();
      }
      atualizado.inscricao = nova;
    }
  }

  if ('acompanhamento' in body) {
    const erro = validarAcompanhamento(body.acompanhamento);
    if (erro) return json({ error: erro }, 400);
    atualizado.acompanhamento = body.acompanhamento;
  }

  if ('completar' in body) aplicarCompletar(atualizado, body.completar);

  await env.CONCURSOS.put(id, JSON.stringify(atualizado));

  return json(atualizado);
}

// ---------------------------------------------------------------- site oficial e completar

// O que veio da leitura do site oficial (js/extrair-site.js) fica em `acompanhamento.site`.
// Limite de tamanho para ninguém encher o KV por esta rota aberta.
function validarAcompanhamento(a) {
  if (a === null) return null;
  if (typeof a !== 'object' || Array.isArray(a)) return 'acompanhamento deve ser um objeto';
  if (JSON.stringify(a).length > 60000) return 'acompanhamento grande demais';
  return null;
}

// Preenche só o que está vazio — nunca troca um valor que já existe.
function aplicarCompletar(alvo, campos) {
  if (!campos || typeof campos !== 'object') return alvo;
  const vazio = v => v === null || v === undefined || v === '';
  const texto = v => (typeof v === 'string' && v.trim() && v.length < 2000 ? v.trim() : null);
  if (vazio(alvo.imagem_url) && texto(campos.imagem_url) && /^https?:\/\//.test(campos.imagem_url)) alvo.imagem_url = campos.imagem_url.trim();
  // contratacao: como o vencedor será contratado (valor do contrato do projeto), tirado do site oficial
  for (const k of ['local_projeto', 'promotor', 'premio', 'descricao', 'contratacao']) {
    if (vazio(alvo[k]) && texto(campos[k])) alvo[k] = texto(campos[k]);
  }
  alvo.datas = { ...(alvo.datas || {}) };
  if (alvo.datas_manuais) return alvo; // datas corrigidas à mão não são completadas
  for (const k of ['inscricao_fim', 'entrega_fim', 'resultado_previsto']) {
    if (!dataValida(alvo.datas[k]) && dataValida(campos[k])) alvo.datas[k] = campos[k];
  }
  return alvo;
}

/**
 * GET /api/concursos/:id/site?url= — busca uma página do site oficial e devolve o HTML, para a
 * página de Acompanhamento ler (o navegador não pode buscar sites de outros domínios direto).
 * Só aceita endereços do mesmo domínio do link oficial (ou da publicação na fonte) do concurso,
 * para não virar um proxy aberto. O HTML passa direto, sem ser processado aqui (o plano gratuito
 * da Cloudflare dá só 10 ms de processamento por pedido).
 */
async function handleSiteOficial(env, id, alvo) {
  const c = await env.CONCURSOS.get(id, 'json');
  if (!c) return json({ error: 'concurso não encontrado' }, 404);
  const base = c.link_oficial || c.fonte_url_original;
  if (!base) return json({ error: 'concurso sem link oficial' }, 422);
  let destino;
  try {
    destino = new URL(alvo || base);
    const host = h => h.replace(/^www\./, '').toLowerCase();
    if (!/^https?:$/.test(destino.protocol) || host(destino.hostname) !== host(new URL(base).hostname)) {
      return json({ error: 'endereço fora do site oficial do concurso' }, 400);
    }
  } catch {
    return json({ error: 'endereço inválido' }, 400);
  }
  let res;
  try {
    res = await fetch(destino.href, {
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml',
        'Accept-Language': 'en,pt-BR;q=0.8',
      },
    });
  } catch (err) {
    return json({ error: `não foi possível abrir o site: ${err.message}` }, 502);
  }
  const tipo = res.headers.get('content-type') || '';
  if (!/html|xml|text\/plain/i.test(tipo)) return json({ error: `o site respondeu com ${tipo || 'conteúdo desconhecido'}, não uma página` }, 415);
  return new Response(res.body, {
    status: res.ok ? 200 : 502,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'X-Site-Status': String(res.status),
      'X-Site-Url': res.url,
      'Access-Control-Expose-Headers': 'X-Site-Status, X-Site-Url',
      ...CORS_HEADERS,
    },
  });
}

function autorizado(request, env) {
  return (request.headers.get('Authorization') || '') === `Bearer ${env.COLLECT_SECRET}`;
}

/** POST /api/manutencao/reparar — conserta as datas de todos os concursos a partir de texto_bruto. */
async function handleReparar(request, env) {
  if (!autorizado(request, env)) return json({ error: 'não autorizado' }, 401);
  const todos = await listAll(env.CONCURSOS);
  const consertados = [];
  for (const c of todos) {
    if (c.datas_manuais) continue; // datas corrigidas à mão ficam como estão
    const novo = repararDatas(c);
    if (novo) {
      await env.CONCURSOS.put(novo.id, JSON.stringify({ ...novo, atualizado_em: new Date().toISOString() }));
      consertados.push(novo.id);
    }
  }
  return json({ concursos: todos.length, consertados: consertados.length });
}

/**
 * POST /api/manutencao/completar — recebe { itens: [{ id, campos?, acompanhamento? }] } (uso manual e
 * manutencao-radar.yml; a coleta semanal não chama mais). Preenche só campos vazios; o
 * acompanhamento é substituído. Marca `completado_em`. A leitura dos sites oficiais hoje é do agente
 * (scripts/ler-acompanhamento.js, via PATCH /api/concursos/:id).
 */
async function handleCompletar(request, env) {
  if (!autorizado(request, env)) return json({ error: 'não autorizado' }, 401);
  let body;
  try { body = await request.json(); } catch { return json({ error: 'corpo inválido' }, 400); }
  const itens = Array.isArray(body?.itens) ? body.itens.slice(0, 40) : [];
  let gravados = 0;
  for (const item of itens) {
    const c = item?.id && await env.CONCURSOS.get(item.id, 'json');
    if (!c) continue;
    const atualizado = aplicarCompletar({ ...c }, item.campos);
    if (item.acompanhamento !== undefined && !validarAcompanhamento(item.acompanhamento)) atualizado.acompanhamento = item.acompanhamento;
    atualizado.completado_em = new Date().toISOString();
    await env.CONCURSOS.put(c.id, JSON.stringify(atualizado));
    gravados++;
  }
  return json({ recebidos: itens.length, gravados });
}

/**
 * DELETE /api/concursos/:id — tira o Concurso do Radar de vez.
 * Antes de apagar, grava uma lápide (`_ignorado:<id>`, com o registro completo e `excluido_em`):
 * sem ela, a coleta seguinte achava o concurso de novo na fonte e o recriava como novo.
 * A coleta compara os candidatos com as lápides e descarta o que bater (ver handleCollect).
 */
async function handleDeleteConcurso(env, id) {
  const existente = await env.CONCURSOS.get(id, 'json');
  if (!existente) {
    return json({ error: 'concurso não encontrado' }, 404);
  }
  await env.CONCURSOS.put(PREFIXO_IGNORADO + id, JSON.stringify({ ...existente, excluido_em: new Date().toISOString() }));
  await env.CONCURSOS.delete(id);
  return json({ deletado: true, id });
}

// Campos que a revisão pode trocar pelo valor do concurso novo (os mesmos 5 da comparação).
const CAMPOS_REVISAO = {
  nome: (alvo, novo) => { alvo.nome = novo.nome; },
  local_projeto: (alvo, novo) => { alvo.local_projeto = novo.local_projeto; },
  inscricao_fim: (alvo, novo) => { alvo.datas = { ...alvo.datas, inscricao_fim: novo.datas?.inscricao_fim ?? null }; },
  entrega_fim: (alvo, novo) => { alvo.datas = { ...alvo.datas, entrega_fim: novo.datas?.entrega_fim ?? null }; },
  link_oficial: (alvo, novo) => { alvo.link_oficial = novo.link_oficial; },
};

/**
 * POST /api/revisao/resolver — decide uma pendência da fila de revisão.
 *
 * Corpo: { existente_id, novo_id, acao, usar_novo? }
 *   acao 'fundir'    -> é o mesmo concurso: o novo entra no existente (fundir() preenche o que
 *                       falta; `usar_novo` lista os campos em conflito em que o valor novo vence).
 *                       O id do novo vai para `ids_fundidos`, para a próxima coleta reconhecê-lo
 *                       direto (nível 1 do dedup) em vez de recriar a pendência.
 *   acao 'separar'   -> são concursos diferentes: o novo entra como concurso próprio.
 *   acao 'arquivar'  -> diferente, mas sem interesse: entra já arquivado (some da lista ativa e
 *                       não volta para a fila nas próximas coletas).
 * Em todos os casos a pendência sai da fila, junto com outras pendências do mesmo concurso novo.
 * Sem autenticação, como PATCH/DELETE (ver nota de segurança no topo).
 */
async function handleResolverPendencia(request, env) {
  let body;
  try { body = await request.json(); } catch { return json({ error: 'corpo inválido — esperado JSON' }, 400); }
  const { existente_id, novo_id, acao, usar_novo = [] } = body || {};
  if (!existente_id || !novo_id || !['fundir', 'separar', 'arquivar'].includes(acao)) {
    return json({ error: 'envie existente_id, novo_id e acao (fundir | separar | arquivar)' }, 400);
  }

  const chave = `${existente_id}__${novo_id}`;
  const pendencia = await env.REVISAO.get(chave, 'json');
  if (!pendencia) return json({ error: 'pendência não encontrada (já resolvida?)' }, 404);
  const novo = pendencia.candidato_novo;
  const agora = new Date().toISOString();
  let resultado;

  if (acao === 'fundir') {
    // usa a versão atual do existente (pode ter mudado desde que a pendência foi criada)
    const existente = await env.CONCURSOS.get(existente_id, 'json');
    if (!existente) return json({ error: 'o concurso existente não está mais no Radar — use "separar"' }, 409);
    const fundido = fundir(existente, novo);
    for (const campo of usar_novo) CAMPOS_REVISAO[campo]?.(fundido, novo);
    fundido.ids_fundidos = [...new Set([...(existente.ids_fundidos || []), novo.id])];
    fundido.atualizado_em = agora;
    await env.CONCURSOS.put(fundido.id, JSON.stringify(fundido));
    resultado = fundido;
  } else {
    const jaExiste = await env.CONCURSOS.get(novo.id, 'json');
    const item = jaExiste || {
      ...novo,
      apelido: novo.apelido || novo.nome,
      status_interno: acao === 'arquivar' ? 'descartado' : (novo.status_interno || 'monitorando'),
      coletado_em: novo.coletado_em || agora,
    };
    if (jaExiste && acao === 'arquivar') item.status_interno = 'descartado';
    item.atualizado_em = agora;
    await env.CONCURSOS.put(item.id, JSON.stringify(item));
    resultado = item;
  }

  // tira da fila esta e qualquer outra pendência do mesmo concurso novo
  const removidas = [];
  let cursor;
  do {
    const page = await env.REVISAO.list({ cursor });
    for (const k of page.keys) {
      if (k.name === chave || k.name.endsWith(`__${novo_id}`)) {
        await env.REVISAO.delete(k.name);
        removidas.push(k.name);
      }
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);

  return json({ ok: true, acao, concurso: resultado, pendencias_removidas: removidas.length });
}

// Campos que a fusão manual pode tirar do concurso absorvido (escolha feita no popup da página).
const CAMPOS_FUSAO_MANUAL = {
  apelido: (a, b) => { a.apelido = b.apelido || b.nome; },
  nome: (a, b) => { a.nome = b.nome; },
  imagem_url: (a, b) => { a.imagem_url = b.imagem_url; },
  local_projeto: (a, b) => { a.local_projeto = b.local_projeto; },
  promotor: (a, b) => { a.promotor = b.promotor; },
  destinado_a: (a, b) => { a.destinado_a = b.destinado_a; },
  premio: (a, b) => { a.premio = b.premio; },
  link_oficial: (a, b) => { a.link_oficial = b.link_oficial; },
  tipo: (a, b) => { a.tipo = b.tipo; },
  escopo: (a, b) => { a.escopo = b.escopo; },
  inscricao: (a, b) => { a.inscricao = b.inscricao; },
  inscricao_fim: (a, b) => { a.datas = { ...a.datas, inscricao_fim: b.datas?.inscricao_fim ?? null }; },
  entrega_fim: (a, b) => { a.datas = { ...a.datas, entrega_fim: b.datas?.entrega_fim ?? null }; },
};

/**
 * POST /api/concursos/fundir — junta dois concursos que já estão no Radar (duplicado que passou
 * pela coleta). Corpo: { manter_id, absorver_id, usar_absorvido: [campos] }.
 * O `manter` fica com o id; fundir() completa o que falta nele com o `absorver` e soma as fontes;
 * os campos listados em `usar_absorvido` passam a ter o valor do absorvido. O id do absorvido vai
 * para `ids_fundidos` (a próxima coleta o reconhece) e ele é apagado. Pendências de revisão que
 * apontavam para o absorvido saem da fila — na coleta seguinte, se ainda fizer sentido, voltam
 * comparadas com o concurso fundido.
 */
async function handleFundirConcursos(request, env) {
  let body;
  try { body = await request.json(); } catch { return json({ error: 'corpo inválido — esperado JSON' }, 400); }
  const { manter_id, absorver_id, usar_absorvido = [] } = body || {};
  if (!manter_id || !absorver_id || manter_id === absorver_id) {
    return json({ error: 'envie manter_id e absorver_id (diferentes)' }, 400);
  }
  const [manter, absorver] = await Promise.all([
    env.CONCURSOS.get(manter_id, 'json'),
    env.CONCURSOS.get(absorver_id, 'json'),
  ]);
  if (!manter || !absorver) return json({ error: 'um dos concursos não está mais no Radar' }, 404);

  const fundido = fundir(manter, absorver);
  for (const campo of usar_absorvido) CAMPOS_FUSAO_MANUAL[campo]?.(fundido, absorver);
  fundido.fontes = [...new Set([...(manter.fontes || [manter.fonte]), ...(absorver.fontes || [absorver.fonte])].filter(Boolean))];
  fundido.ids_fundidos = [...new Set([...(manter.ids_fundidos || []), absorver.id, ...(absorver.ids_fundidos || [])])];
  // A situação mais avançada dos dois vence (inscrito > acompanhando > monitorando > arquivado):
  // antes ficava sempre a do `manter`, e um concurso em acompanhamento saía dele ao ser fundido.
  // A leitura do site oficial (`acompanhamento`) vem junto de quem tiver.
  const ORDEM_SITUACAO = ['descartado', 'monitorando', 'acompanhando', 'inscrito'];
  const peso = c => ORDEM_SITUACAO.indexOf(c.status_interno || 'monitorando');
  if (peso(absorver) > peso(manter)) fundido.status_interno = absorver.status_interno;
  if (!fundido.acompanhamento?.lido_em && absorver.acompanhamento?.lido_em) fundido.acompanhamento = absorver.acompanhamento;
  else if (!fundido.acompanhamento && absorver.acompanhamento) fundido.acompanhamento = absorver.acompanhamento;
  // fica a primeira captura, para a etiqueta "Novo" não reaparecer
  const coletas = [manter.coletado_em, absorver.coletado_em].filter(Boolean).sort();
  if (coletas.length) fundido.coletado_em = coletas[0];
  fundido.atualizado_em = new Date().toISOString();

  await env.CONCURSOS.put(fundido.id, JSON.stringify(fundido));
  await env.CONCURSOS.delete(absorver.id);

  let removidas = 0;
  let cursor;
  do {
    const page = await env.REVISAO.list({ prefix: `${absorver.id}__`, cursor });
    for (const k of page.keys) { await env.REVISAO.delete(k.name); removidas++; }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);

  return json({ ok: true, concurso: fundido, removido_id: absorver.id, pendencias_removidas: removidas });
}

async function handleCollectTerrenos(request, env) {
  const auth = request.headers.get('Authorization') || '';
  if (auth !== `Bearer ${env.COLLECT_SECRET}`) {
    return json({ error: 'não autorizado' }, 401);
  }

  const payload = await request.json();
  const { oportunidades: recebidas = [], corretoresCandidatos: todosCandidatos = [] } = payload || {};

  // 0. Terrenos apagados no painel (lápide) não voltam, nem o corretor que veio só por causa deles.
  const lapides = await Promise.all(recebidas.map(op => env.OPORTUNIDADES.get(LAPIDE_TERRENO + op.id)));
  const apagadas = new Set(recebidas.filter((_, i) => lapides[i] !== null).map(op => op.id));
  const oportunidades = recebidas.filter(op => !apagadas.has(op.id));
  const corretoresCandidatos = todosCandidatos.filter(c => !apagadas.has(c.oportunidade_id));

  // 1. Processa candidatos a Corretor primeiro — oportunidades de persona
  // "corretor" (ex: YouTube) e o enriquecimento do ZAP dependem dos ids
  // resultantes pra preencher corretor_vinculado_id.
  // Oportunidades que já existem: o corretor ligado à mão no painel não é trocado pela coleta.
  const existentes = await Promise.all(oportunidades.map(op => env.OPORTUNIDADES.get(op.id, 'json')));
  const ligadasAMao = new Set(existentes.filter(a => a?.campos_manuais?.includes('corretor_vinculado_id')).map(a => a.id));
  const candidatos = corretoresCandidatos.map(c => (ligadasAMao.has(c.oportunidade_id) ? { ...c, oportunidade_id: null } : c));

  const corretoresExistentes = await listAll(env.CORRETORES);
  const { corretores: corretoresAtualizados, vinculos } = processarCandidatosCorretor(corretoresExistentes, candidatos);

  for (const corretor of corretoresAtualizados.values()) {
    await env.CORRETORES.put(corretor.id, JSON.stringify(corretor));
  }

  // 2. Grava as Oportunidades (sem dedup entre fontes por ora — cada fonte
  // gera seu próprio id; ver TERRENOS.md, não havia decisão de dedup entre
  // fontes de terrenista igual à de Concurso).
  // Uma oportunidade que já existe (coletada de novo) mantém o que foi decidido no painel
  // (situação e qualquer campo que a coleta não produz) e a data da primeira coleta.
  for (const [i, op] of oportunidades.entries()) {
    const antiga = existentes[i];
    const gravar = {
      ...(antiga || {}),
      ...op,
      // terreno ou imóvel para retrofit (TERRENOS.md); OLX e ZAP só trazem terrenos
      categoria: op.categoria || antiga?.categoria || 'terreno',
      corretor_vinculado_id: vinculos.get(op.id) || antiga?.corretor_vinculado_id || op.corretor_vinculado_id || null,
    };
    if (antiga) {
      gravar.status_interno = antiga.status_interno || op.status_interno;
      gravar.coletado_em = antiga.coletado_em || op.coletado_em;
      // o que foi editado à mão no painel fica como está (ver worker/terrenos.js)
      for (const k of antiga.campos_manuais || []) gravar[k] = antiga[k] ?? null;
      for (const k of ['observacoes', 'funil']) if (k in antiga) gravar[k] = antiga[k];
    }
    await env.OPORTUNIDADES.put(op.id, JSON.stringify(gravar));
  }

  return json({
    oportunidades_gravadas: oportunidades.length,
    ignoradas_por_terem_sido_apagadas: apagadas.size,
    corretores_atualizados: corretoresAtualizados.size,
  });
}

// ---------------------------------------------------------------- cópia da lista
//
// Ler a lista chave por chave custa uma leitura de KV por item (~220 concursos → ~1 s e 220 leituras
// da cota diária a cada página aberta). Cada namespace guarda então uma cópia da lista inteira na
// chave `_lista` ({ em, itens: { chave: valor } }), e as rotas GET leem só ela.
//
// A cópia é mantida assim:
//   - toda gravação (put/delete) feita por uma rota passa por rastrear(); ao fim da rota, as
//     mudanças são aplicadas na cópia (ler, mudar, gravar). Lápides e chaves internas não contam;
//   - se a cópia faltar, é montada na hora a partir das chaves; se tiver mais de COPIA_VALIDADE_MS,
//     é servida assim mesmo e remontada em segundo plano (corrige qualquer divergência);
//   - `?fresco=1` (botão "Recarregar") remonta antes de responder.
// O KV aceita 1 gravação por segundo na mesma chave: se a gravação da cópia for recusada,
// tenta de novo depois de 1 s.

const LISTAS = ['CONCURSOS', 'REVISAO', 'OPORTUNIDADES', 'CORRETORES', 'LICITACOES'];
const CHAVE_COPIA = '_lista';
const COPIA_VALIDADE_MS = 60 * 60 * 1000;

// A cópia da lista leva só o que as páginas mostram. Licitações (PNCP): o texto complementar sai
// das contratadas e encurta nas abertas — a cópia é lida e interpretada a cada página aberta, e o
// plano gratuito dá 10 ms de processamento por pedido. O registro completo continua na chave dele.
// Na leitura do termo de referência, a lista leva só os valores (sem os trechos), que o detalhe
// busca no registro inteiro (GET /api/licitacoes/:id).
function enxugar(item) {
  if (!item || item.fonte !== 'pncp.gov.br') return item;
  const { informacao_complementar: comp, tr, ...resto } = item;
  if (tr) resto.tr = { legivel: tr.legivel, erro: tr.erro, area_m2: tr.area_m2, fases: tr.fases, disciplinas: tr.disciplinas, bim: tr.bim, prazo: tr.prazo ? { valor: tr.prazo.valor, unidade: tr.prazo.unidade } : null };
  if (!comp || item.fase === 'contratada') return resto;
  return { ...resto, informacao_complementar: comp.length > 600 ? `${comp.slice(0, 600)}…` : comp };
}

async function montarCopia(kv) {
  const itens = {};
  let cursor;
  do {
    const page = await kv.list({ cursor });
    const chaves = page.keys.filter(k => !k.name.startsWith('_'));
    const valores = await Promise.all(chaves.map(k => kv.get(k.name, 'json')));
    chaves.forEach((k, i) => { if (valores[i]) itens[k.name] = enxugar(valores[i]); });
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return { em: Date.now(), itens };
}

async function gravarCopia(kv, copia) {
  for (let tentativa = 0; tentativa < 3; tentativa++) {
    try { await kv.put(CHAVE_COPIA, JSON.stringify(copia)); return; } catch (err) {
      if (tentativa === 2) { console.error('não deu para gravar a cópia da lista:', err.message); return; }
      await new Promise(r => setTimeout(r, 1100));
    }
  }
}

async function listarRapido(kv, ctx, fresco) {
  let copia = fresco ? null : await kv.get(CHAVE_COPIA, 'json');
  if (!copia || !copia.itens) {
    copia = await montarCopia(kv);
    ctx.waitUntil(gravarCopia(kv, copia));
  } else if (Date.now() - (copia.em || 0) > COPIA_VALIDADE_MS) {
    ctx.waitUntil(montarCopia(kv).then(nova => gravarCopia(kv, nova)));
  }
  return Object.values(copia.itens);
}

/** Envolve os namespaces para anotar o que cada rota grava ou apaga. */
function rastrear(env) {
  const mudancas = {};
  const envRastreado = { ...env };
  for (const nome of LISTAS) {
    const kv = env[nome];
    if (!kv) continue;
    const anotar = (chave, valor) => {
      if (String(chave).startsWith('_')) return;
      (mudancas[nome] ||= new Map()).set(chave, valor);
    };
    envRastreado[nome] = {
      get: (...a) => kv.get(...a),
      list: (...a) => kv.list(...a),
      put: async (chave, valor, ...a) => { await kv.put(chave, valor, ...a); anotar(chave, valor); },
      delete: async chave => { await kv.delete(chave); anotar(chave, null); },
    };
  }
  return { envRastreado, mudancas };
}

async function aplicarNaCopia(env, nome, mudancas) {
  const kv = env[nome];
  let copia = await kv.get(CHAVE_COPIA, 'json');
  if (!copia || !copia.itens) copia = await montarCopia(kv); // já inclui as mudanças recém-gravadas
  else {
    for (const [chave, valor] of mudancas) {
      if (valor === null) delete copia.itens[chave];
      else { try { copia.itens[chave] = enxugar(JSON.parse(valor)); } catch { /* valor não-JSON: não entra na lista */ } }
    }
  }
  await gravarCopia(kv, copia);
}

/**
 * GET  /api/concursos/:id/projeto -> prévia (ver worker/projetos.js)
 * POST /api/concursos/:id/projeto -> cria o projeto, marca o concurso como inscrito e guarda o projeto nele
 */
async function handleProjeto(request, env, id) {
  const c = await env.CONCURSOS.get(id, 'json');
  if (!c) return json({ error: 'concurso não encontrado' }, 404);
  try {
    if (request.method === 'GET') return json(await planejar(env, c));
    const { projeto } = await criarProjeto(env, c);
    const atualizado = {
      ...c, status_interno: 'inscrito', atualizado_em: new Date().toISOString(),
      projeto: { ...projeto, enviado_em: new Date().toISOString() },
    };
    await env.CONCURSOS.put(id, JSON.stringify(atualizado));
    return json(atualizado);
  } catch (err) {
    return json({ error: err.message }, err.status && err.status < 600 ? err.status : 500);
  }
}

function iguais(a, b) {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let dif = ea.length ^ eb.length;
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) dif |= (ea[i] || 0) ^ (eb[i] || 0);
  return dif === 0;
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS_HEADERS });
    // senha do painel ou segredo da coleta; sem a senha configurada, recusa tudo
    if (!env.RADAR_SENHA) return json({ error: 'senha do servidor não configurada' }, 503);
    const auth = request.headers.get('Authorization') || '';
    const ok = iguais(auth, `Bearer ${env.RADAR_SENHA}`) || (env.COLLECT_SECRET && iguais(auth, `Bearer ${env.COLLECT_SECRET}`));
    if (!ok) return json({ error: 'senha incorreta' }, 401);
    if (new URL(request.url).pathname === '/estado') return json({ ok: true });

    const { envRastreado, mudancas } = rastrear(env);
    const resposta = await rotear(request, envRastreado, ctx);
    const nomes = Object.keys(mudancas);
    // Espera a cópia ficar em dia antes de responder: assim a página que recarregar logo depois
    // já recebe a lista com a mudança.
    if (nomes.length) await Promise.all(nomes.map(n => aplicarNaCopia(env, n, mudancas[n])));
    return resposta;
  },
};

async function rotear(request, env, ctx) {
    const url = new URL(request.url);
    const fresco = url.searchParams.get('fresco') === '1';

    if (request.method === 'GET' && url.pathname === '/api/concursos') {
      return json(await listarRapido(env.CONCURSOS, ctx, fresco));
    }

    if (request.method === 'GET' && url.pathname === '/api/revisao') {
      return json(await listarRapido(env.REVISAO, ctx, fresco));
    }

    if (request.method === 'POST' && url.pathname === '/api/concursos/fundir') {
      return handleFundirConcursos(request, env);
    }

    if (request.method === 'POST' && url.pathname === '/api/revisao/resolver') {
      return handleResolverPendencia(request, env);
    }

    if (request.method === 'POST' && url.pathname === '/api/collect') {
      return handleCollect(request, env);
    }

    if (request.method === 'POST' && url.pathname === '/api/manutencao/reparar') {
      return handleReparar(request, env);
    }

    if (request.method === 'POST' && url.pathname === '/api/manutencao/completar') {
      return handleCompletar(request, env);
    }

    const matchProjeto = url.pathname.match(/^\/api\/concursos\/([^/]+)\/projeto$/);
    if (matchProjeto && ['GET', 'POST'].includes(request.method)) {
      return handleProjeto(request, env, decodeURIComponent(matchProjeto[1]));
    }

    const matchSite = url.pathname.match(/^\/api\/concursos\/([^/]+)\/site$/);
    if (request.method === 'GET' && matchSite) {
      return handleSiteOficial(env, decodeURIComponent(matchSite[1]), url.searchParams.get('url'));
    }

    // Rotas /api/concursos/:id — checadas antes do GET genérico de cima
    // porque o pathname aqui tem um segmento a mais.
    const matchConcursoId = url.pathname.match(/^\/api\/concursos\/([^/]+)$/);
    if (matchConcursoId) {
      const id = decodeURIComponent(matchConcursoId[1]);
      if (request.method === 'PATCH') {
        return handlePatchConcurso(request, env, id);
      }
      if (request.method === 'DELETE') {
        return handleDeleteConcurso(env, id);
      }
    }

    if (request.method === 'GET' && url.pathname === '/api/oportunidades') {
      return json(await listarRapido(env.OPORTUNIDADES, ctx, fresco));
    }

    if (request.method === 'GET' && url.pathname === '/api/corretores') {
      return json(await listarRapido(env.CORRETORES, ctx, fresco));
    }

    // Terrenos: edição manual e criação à mão (worker/terrenos.js)
    if (request.method === 'POST' && url.pathname === '/api/corretores') {
      return criarCorretorManual(request, env, json);
    }
    if (request.method === 'POST' && url.pathname === '/api/oportunidades') {
      return criarOportunidadeManual(request, env, json);
    }
    const matchCorretor = url.pathname.match(/^\/api\/corretores\/([^/]+)$/);
    if (request.method === 'PATCH' && matchCorretor) {
      return patchCorretor(request, env, decodeURIComponent(matchCorretor[1]), json);
    }
    const matchOportunidade = url.pathname.match(/^\/api\/oportunidades\/([^/]+)$/);
    if (request.method === 'PATCH' && matchOportunidade) {
      return patchOportunidade(request, env, decodeURIComponent(matchOportunidade[1]), json);
    }
    if (request.method === 'DELETE' && matchOportunidade) {
      return apagarOportunidade(env, decodeURIComponent(matchOportunidade[1]), json);
    }

    if (request.method === 'POST' && url.pathname === '/api/collect-terrenos') {
      return handleCollectTerrenos(request, env);
    }

    // Licitações (PNCP) — worker/licitacoes.js
    if (request.method === 'GET' && url.pathname === '/api/licitacoes') {
      return json(await listarRapido(env.LICITACOES, ctx, fresco));
    }
    if (request.method === 'POST' && url.pathname === '/api/collect-licitacoes') {
      if (!autorizado(request, env)) return json({ error: 'não autorizado' }, 401);
      return coletarLicitacoes(request, env, json);
    }
    if (request.method === 'POST' && url.pathname === '/api/manutencao/limpar-licitacoes') {
      if (!autorizado(request, env)) return json({ error: 'não autorizado' }, 401);
      return limparLicitacoes(env, json);
    }
    const matchLicitacao = url.pathname.match(/^\/api\/licitacoes\/([^/]+)$/);
    const matchPncp = url.pathname.match(/^\/api\/licitacoes\/([^/]+)\/pncp$/);
    if (request.method === 'GET' && matchPncp) {
      return arquivoPncp(env, decodeURIComponent(matchPncp[1]), url.searchParams.get('url'), json, CORS_HEADERS);
    }
    if (request.method === 'GET' && matchLicitacao) {
      return lerLicitacao(env, decodeURIComponent(matchLicitacao[1]), json);
    }
    if (request.method === 'PATCH' && matchLicitacao) {
      return patchLicitacao(request, env, decodeURIComponent(matchLicitacao[1]), json);
    }

    return json({ error: 'não encontrado' }, 404);
}

// ---------------------------------------------------------------- Universo (Worker a Worker)
// O Início do Universo mostra as novidades do dia (Cid, 19/11): quantos concursos, terrenos, licitações
// e contratos de obra entraram hoje (coletado_em = data da primeira coleta, em Brasília). Conta com as
// mesmas regras do filtro ?novos=AAAA-MM-DD das páginas (js/comum.js), para o número bater com a lista.
// Ligação no universo-hub: [[services]] RADAR → radar-odisse, entrypoint "Universo". Sem senha: só outro
// Worker da mesma conta alcança este ponto de entrada.
const TZ_BR = 'America/Sao_Paulo';
const diaBR = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ_BR, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const OCULTOS_TERRENO = new Set(['descartado', 'abordado', 'no_funil']);

// Mapa de preços do Universo (Cid, 19/11): os contratos só de projeto (Brasil inteiro, PNCP) e os
// concursos com a contratação do vencedor. Só dados públicos de origem; a situação e as observações do
// painel do Radar não saem daqui.
function paraPreco(l) {
  const tr = l.tr || null;
  return {
    id: l.id, objeto: l.objeto, orgao: l.orgao, esfera: l.esfera, municipio: l.municipio, uf: l.uf,
    escopo: l.escopo || [], contratada: l.vencedor?.nome || null, pessoa: l.vencedor?.pessoa || null,
    valor: typeof l.valor_global === 'number' ? l.valor_global / 100 : null, assinatura: l.assinatura || null,
    link: l.link_pncp || null,
    contrato: l.documentos?.contrato?.url || null, tr: l.documentos?.tr?.url || null, tr_tipo: l.documentos?.tr?.tipo || null,
    leitura: tr ? { legivel: !!tr.legivel, erro: tr.erro || null, area_m2: tr.area_m2 ?? null, fases: tr.fases || [], disciplinas: tr.disciplinas || [], bim: !!tr.bim, prazo: tr.prazo ? { valor: tr.prazo.valor, unidade: tr.prazo.unidade } : null } : null,
  };
}

export class Universo extends WorkerEntrypoint {
  async precos() {
    const [licitacoes, concursos] = await Promise.all([
      listarRapido(this.env.LICITACOES, this.ctx, false),
      listarRapido(this.env.CONCURSOS, this.ctx, false),
    ]);
    const contratos = licitacoes
      .filter((l) => l.fase === 'contratada' && l.tipo_objeto === 'projeto' && l.status_interno !== 'descartado')
      .map(paraPreco);
    const conc = concursos
      .filter((c) => c.status_interno !== 'descartado' && (c.contratacao || c.acompanhamento?.site?.contratacao?.length))
      .map((c) => ({
        id: c.id, nome: c.apelido || c.nome, promotor: c.promotor || null, local: c.local_projeto || null, tipo: c.tipo || null,
        premio: c.premio || null, contratacao: c.contratacao || null, linhas: c.acompanhamento?.site?.contratacao || [],
        areas: c.acompanhamento?.site?.areas || [], link: c.link_oficial || c.fonte_url_original || null,
        inscricao_fim: c.datas?.inscricao_fim || null,
      }));
    return { em: new Date().toISOString(), contratos, concursos: conc };
  }


  async novidades(dia) {
    const alvo = /^\d{4}-\d{2}-\d{2}$/.test(dia || '') ? dia : diaBR(new Date());
    const doDia = (x) => {
      if (!x || !x.coletado_em) return false;
      const t = new Date(x.coletado_em);
      return !Number.isNaN(t.getTime()) && diaBR(t) === alvo;
    };
    const [concursos, terrenos, licitacoes] = await Promise.all([
      listarRapido(this.env.CONCURSOS, this.ctx, false),
      listarRapido(this.env.OPORTUNIDADES, this.ctx, false),
      listarRapido(this.env.LICITACOES, this.ctx, false),
    ]);
    const lic = licitacoes.filter((l) => doDia(l) && l.status_interno !== 'descartado');
    return {
      dia: alvo,
      concursos: concursos.filter((c) => doDia(c) && c.status_interno !== 'descartado').length,
      terrenos: terrenos.filter((o) => doDia(o) && !OCULTOS_TERRENO.has(o.status_interno)).length,
      licitacoes: lic.filter((l) => l.fase !== 'contratada').length,
      contratos: lic.filter((l) => l.fase === 'contratada' && l.tipo_objeto !== 'projeto').length,
    };
  }
}
