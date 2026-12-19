#!/usr/bin/env node
// Mãos do agente Hermes no Radar. Duas ações (env ACAO):
//   ler     — GET /api/concursos e grava out/concursos.json
//   coletar — lê data/agente/novos.json (Concursos analisados, já com evidência) e faz POST /api/collect
//             (usa COLLECT_SECRET). Pula ids já no registro; DRY=1 só valida. Ao final relê o registro e
//             confirma quais ids entraram (fusões e revisões aparecem no resultado do Worker).
//   aplicar — lê data/agente/patches.json ([{ id, motivo?, body }]) e faz PATCH /api/concursos/:id.
//             Com DRY=1 só valida e mostra o que faria. Ao final relê o registro (out/concursos-depois.json).
// Só aceita no body: datas, link_oficial, status_interno, campos, acompanhamento, completar (completar só preenche vazio; o que o PATCH do Worker suporta).
// Secrets chegam por env (WORKER_URL, SENHA); nunca são impressos.
const fs = require('fs');

const BASE = (process.env.WORKER_URL || '').replace(/\/+$/, '');
const SENHA = process.env.SENHA || '';
const ACAO = process.env.ACAO || 'ler';
const DRY = process.env.DRY === '1';
const COLLECT = process.env.COLLECT_SECRET || '';
const NOVOS = process.env.NOVOS || 'data/agente/novos.json';
const ARQUIVO = process.env.PATCHES || 'data/agente/patches.json';
const PERMITIDOS = new Set(['datas', 'link_oficial', 'status_interno', 'campos', 'acompanhamento', 'completar']);
const ID_OK = /^[a-z]+-\d{4}-[0-9a-f]{8}$/;

function falhar(msg) { console.error('::error::' + msg); process.exit(1); }
if (!BASE || !SENHA) falhar('Faltam os secrets RADAR_WORKER_URL e/ou RADAR_SENHA.');

async function chamar(metodo, caminho, corpo, token = SENHA) {
  const r = await fetch(BASE + caminho, {
    method: metodo,
    headers: { Authorization: `Bearer ${token}`, ...(corpo ? { 'Content-Type': 'application/json' } : {}) },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  const texto = await r.text();
  let dados; try { dados = JSON.parse(texto); } catch { dados = texto; }
  return { status: r.status, ok: r.ok, dados };
}

async function ler(destino) {
  const r = await chamar('GET', '/api/concursos');
  if (!r.ok || !Array.isArray(r.dados)) falhar(`GET /api/concursos falhou (${r.status}).`);
  fs.mkdirSync('out', { recursive: true });
  fs.writeFileSync(destino, JSON.stringify(r.dados, null, 1));
  console.log(`${r.dados.length} concursos -> ${destino}`);
  return r.dados;
}

function validar(patches) {
  if (!Array.isArray(patches)) falhar(`${ARQUIVO} deve ser uma lista.`);
  patches.forEach((p, i) => {
    if (!p || !ID_OK.test(p.id || '')) falhar(`item ${i}: id inválido.`);
    const chaves = Object.keys(p.body || {});
    if (!chaves.length) falhar(`${p.id}: body vazio.`);
    for (const k of chaves) if (!PERMITIDOS.has(k)) falhar(`${p.id}: campo '${k}' não permitido (use ${[...PERMITIDOS].join(', ')}).`);
    if ('completar' in p.body && (!p.body.completar || typeof p.body.completar !== 'object' || Array.isArray(p.body.completar))) falhar(`${p.id}: completar deve ser objeto.`);
    if ('acompanhamento' in p.body) {
      const a = p.body.acompanhamento;
      if (a !== null && (typeof a !== 'object' || Array.isArray(a))) falhar(`${p.id}: acompanhamento deve ser objeto ou null.`);
      if (JSON.stringify(a).length > 60000) falhar(`${p.id}: acompanhamento grande demais (máx. 60000).`);
    }
  });
}

const DATA_OK = v => v === null || /^\d{4}-\d{2}-\d{2}$/.test(v);
function validarNovos(itens) {
  if (!Array.isArray(itens)) falhar(`${NOVOS} deve ser uma lista.`);
  for (const c of itens) {
    if (!ID_OK.test(c.id || '')) falhar(`novo: id inválido (${c.id}).`);
    if (!c.nome || !/^https?:\/\//.test(c.fonte_url_original || '')) falhar(`${c.id}: faltam nome ou fonte_url_original.`);
    if (c.status_interno !== 'monitorando') falhar(`${c.id}: item novo entra como monitorando.`);
    if (!c.datas || !DATA_OK(c.datas.inscricao_fim) || !DATA_OK(c.datas.entrega_fim)) falhar(`${c.id}: datas inválidas.`);
    if (!c.datas.inscricao_fim && !c.datas.entrega_fim) falhar(`${c.id}: sem nenhuma data.`);
  }
}

async function coletar() {
  if (!COLLECT) falhar('Falta o secret RADAR_COLLECT_SECRET.');
  const itens = JSON.parse(fs.readFileSync(NOVOS, 'utf8'));
  validarNovos(itens);
  const antes = await ler('out/concursos-antes.json');
  const ja = new Set(antes.map(c => c.id));
  const enviar = itens.filter(c => !ja.has(c.id));
  console.log(`${itens.length} novos no arquivo, ${enviar.length} a enviar${DRY ? ' (DRY: nada será gravado)' : ''}`);
  if (DRY || !enviar.length) { enviar.forEach(c => console.log(`DRY  ${c.id} ${c.nome}`)); return; }
  const r = await chamar('POST', '/api/collect', enviar, COLLECT);
  console.log(`POST /api/collect -> ${r.status} ${JSON.stringify(r.dados)}`);
  if (!r.ok) falhar('Worker recusou a coleta.');
  const depois = await ler('out/concursos-depois.json');
  const ids = new Set(depois.map(c => c.id));
  let faltam = 0;
  for (const c of enviar) { const ok = ids.has(c.id); console.log(`${ok ? 'OK  ' : 'FALTA'} ${c.id} ${c.nome}`); if (!ok) faltam++; }
  if (faltam) console.log(`::warning::${faltam} item(ns) não aparecem pelo id (fundidos em outro registro ou enviados à revisão — veja o resultado acima).`);
}

(async () => {
  if (ACAO === 'coletar') { await coletar(); return; }
  if (ACAO === 'ler') { await ler('out/concursos.json'); return; }
  if (ACAO !== 'aplicar') falhar(`ACAO desconhecida: ${ACAO}`);

  const patches = JSON.parse(fs.readFileSync(ARQUIVO, 'utf8'));
  validar(patches);
  console.log(`${patches.length} patches${DRY ? ' (DRY: nada será gravado)' : ''}`);
  const antes = await ler('out/concursos-antes.json');
  const porId = new Map(antes.map(c => [c.id, c]));
  const resultados = [];
  let falhas = 0;
  for (const p of patches) {
    if (!porId.has(p.id)) { console.log(`PULA ${p.id}: não existe no registro`); resultados.push({ id: p.id, status: 'inexistente' }); falhas++; continue; }
    if (DRY) { console.log(`DRY  ${p.id} ${JSON.stringify(p.body)}`); resultados.push({ id: p.id, status: 'dry' }); continue; }
    const r = await chamar('PATCH', `/api/concursos/${encodeURIComponent(p.id)}`, p.body);
    console.log(`${r.ok ? 'OK  ' : 'ERRO'} ${p.id} -> ${r.status}${r.ok ? '' : ' ' + JSON.stringify(r.dados)}`);
    if (!r.ok) falhas++;
    resultados.push({ id: p.id, status: r.status });
  }
  fs.writeFileSync('out/aplicado.json', JSON.stringify(resultados, null, 1));
  if (!DRY) await ler('out/concursos-depois.json');
  if (falhas) falhar(`${falhas} patch(es) não aplicados.`);
})().catch(e => falhar(e.message));
