// Parser: fadea.org.ar — Federação Argentina de Entidades de Arquitetura.
//
// Fonte: página "Concursos" (`?page_id=1441`), seção "CONCURSOS VIGENTES".
// É a listagem institucional mais estruturada da região: cada concurso traz
// organizador, abertura e cierre em HTML estável (grid `a.concurso-item-link`).
// Concurso argentino é vinculante — o vencedor recebe o encargo do projeto —,
// por isso esta é a fonte que mais interessa ao Radar fora do Brasil.
//
// Sem RSS e sem REST API (`/wp-json/` responde 404): leitura da listagem.
// Só enumera; datas e promotor ficam no texto bruto para o agente conferir na
// página, conforme a regra de evidência.

const cheerio = require('cheerio');
const { generateId } = require('./lib/normalize');
const { semTags } = require('./lib/wp-rest');

const FONTE = 'fadea.org.ar';
const URL_LISTAGEM = 'https://fadea.org.ar/?page_id=1441';
const TIMEOUT_MS = 20000;

/**
 * URL da capa do concurso na listagem. O WordPress entrega a miniatura
 * (`...-240x300.webp`); o arquivo original é o mesmo nome sem o sufixo de
 * tamanho — conferido na página de detalhe (concurso_hospital.webp). Se houver
 * `srcset`, o maior candidato ganha.
 */
function extrairImagem(el, $) {
  const img = $(el).find('.concurso-imagen img').first();
  const srcset = img.attr('srcset');
  if (srcset) {
    const maior = srcset.split(',')
      .map(s => s.trim().split(/\s+/))
      .map(([url, desc]) => ({ url, w: parseInt(desc || '0', 10) || 0 }))
      .sort((a, b) => b.w - a.w)[0]?.url;
    if (maior) return maior;
  }
  const src = img.attr('src');
  if (!src) return null;
  return src.replace(/-\d+x\d+(?=\.(?:jpe?g|png|webp|gif|avif)$)/i, '');
}

/** Extrai os concursos vigentes do HTML da listagem. Função pura (testável). */
function extrairDeHtml(html) {
  const $ = cheerio.load(html);
  const itens = [];
  $('a.concurso-item-link').each((_, el) => {
    const link = $(el).attr('href');
    const titulo = semTags($(el).find('.concurso-titulo').first().text());
    if (!link || !titulo) return;
    const promotor = semTags($(el).find('.concurso-organizador').text()).replace(/^Organizador:\s*/i, '');
    const apertura = semTags($(el).find('.concurso-apertura').text()).replace(/^Apertura:\s*/i, '');
    const cierre = semTags($(el).find('.concurso-cierre').text()).replace(/^Cierre:\s*/i, '');
    itens.push({
      titulo,
      link,
      imagem: extrairImagem(el, $),
      promotor: promotor || null,
      textoBruto: [promotor && `Organizador: ${promotor}`, apertura && `Apertura: ${apertura}`, cierre && `Cierre: ${cierre}`]
        .filter(Boolean).join(' · ').slice(0, 500),
    });
  });
  return itens;
}

async function parse() {
  const res = await fetch(URL_LISTAGEM, {
    headers: { 'User-Agent': 'RadarOdisse/1.0 (+https://github.com/cidclementino/radar-odisse)' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`fadea.org.ar respondeu ${res.status}`);
  const itens = extrairDeHtml(await res.text());
  const agora = new Date().toISOString();

  return itens.map(i => ({
    id: generateId(FONTE, i.link, i.titulo),
    nome: i.titulo,
    promotor: i.promotor,
    local_projeto: 'Argentina',
    destinado_a: null,
    escopo: ['arquitetura'],
    tipo: 'nacional',
    imagem_url: i.imagem,
    premio: null,
    inscricao: { gratuita: null, custo: null, obs: null },
    banca_definida: null,
    banca_obs: null,
    datas: { inscricao_fim: null, entrega_fim: null, resultado_previsto: null, texto_bruto: i.textoBruto },
    link_oficial: i.link,
    status_interno: 'monitorando',
    motivo_descarte: null,
    fontes: [FONTE],
    fonte_url_original: i.link,
    coletado_em: agora,
    atualizado_em: agora,
  }));
}

module.exports = { parse, FONTE, extrairDeHtml, URL_LISTAGEM };

if (require.main === module) {
  parse().then(items => console.log(JSON.stringify(items, null, 2)))
    .catch(err => { console.error('Erro ao ler fadea.org.ar:', err.message); process.exit(1); });
}
