// Helper: WordPress REST API para as fontes institucionais LATAM.
//
// Por que REST e não RSS: os feeds dos colégios publicam o fluxo de notícias
// inteiro (posse de diretor, exposição, prêmio de terceiro). A REST API deixa
// filtrar por categoria ("concursos") e por busca, o que corta a maior parte do
// ruído na origem. Só o modo B interessa aqui: enumerar (id, nome, link).
//
// Sem extração de campo por regex: `datas` e `premio` ficam null. A análise é do
// agente, com trecho literal (ver BRIEFING.md, "Rodada semanal do agente").

const TIMEOUT_MS = 20000;

/**
 * GET na REST API de posts de um site WordPress.
 * @param {string} base ex. 'https://cap.org.pe'
 * @param {object} params query string (categories, search, after, per_page...)
 * @param {string} [tipoPost] 'posts' (padrão) ou um tipo de post próprio, ex. 'concurso'
 * @returns {Promise<Array<{titulo:string, link:string, data:string, resumo:string}>>}
 */
async function postsWp(base, params = {}, tipoPost = 'posts') {
  const url = new URL(`/wp-json/wp/v2/${tipoPost}`, base);
  const query = { per_page: '30', _fields: 'title,link,date,excerpt', ...params };
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  }
  const res = await fetch(url, {
    headers: { 'User-Agent': 'RadarOdisse/1.0 (+https://github.com/cidclementino/radar-odisse)', Accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`WP REST ${base} respondeu ${res.status}`);
  const json = await res.json();
  if (!Array.isArray(json)) throw new Error(`WP REST ${base} não devolveu lista`);
  return json.map(normalizarPost).filter(p => p.link && p.titulo);
}

function semTags(html) {
  return String(html || '').replace(/<[^>]+>/g, ' ').replace(/&hellip;/g, '…')
    .replace(/&nbsp;/g, ' ').replace(/&#8230;/g, '…')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#8211;/g, '–')
    .replace(/\s+/g, ' ').trim();
}

function normalizarPost(post) {
  return {
    titulo: semTags(post?.title?.rendered || post?.title),
    link: post?.link || null,
    data: (post?.date || '').slice(0, 10) || null,
    resumo: semTags(post?.excerpt?.rendered || post?.excerpt).slice(0, 400),
  };
}

// Post de resultado/premiação: concurso já julgado, não é oportunidade aberta.
const RE_RESULTADO = /\b(ganador(es)?|resultad[oa]s?|actas?\b|premiaci[oó]n|fallo|deliberaci[oó]n|entrega de premios|ya tiene|premiados)\b/i;

// Ruído que também usa a palavra "convocatoria/concurso": vaga de emprego, agenda
// de eventos, serviço administrativo, comunicado de acompanhamento (absolvição de
// consultas, lista de finalistas) e concurso de mérito para cargo.
const RE_NAO_CONCURSO = /convocatoria laboral|convocatoria de personal|oportunidad laboral|agenda de inter[eé]s|toma de inventario|bolsa de trabajo|pasante|absoluci[oó]n de consultas|proyectos finalistas|conferencista|p[úu]blico de m[eé]ritos|proyectos de t[ií]tulo/i;

// Sinal mínimo de chamada de concurso no título (quando a categoria não garante).
const RE_CHAMADA = /\b(concurso|concursos|convocatoria|anteproyecto|competencia|bienal|premio|licitaci[oó]n|bases)\b/i;

function ehResultado(titulo) {
  return RE_RESULTADO.test(String(titulo || ''));
}

function pareceChamada(titulo) {
  return RE_CHAMADA.test(String(titulo || '')) && !RE_NAO_CONCURSO.test(String(titulo || ''));
}

/**
 * Converte a lista da REST API em candidatos: filtra resultado e, se
 * `exigirChamada`, exige sinal de concurso no título.
 */
function filtrarPosts(posts, { exigirChamada = false } = {}) {
  return posts.filter(p => !ehResultado(p.titulo) && (!exigirChamada || pareceChamada(p.titulo)));
}

module.exports = { postsWp, filtrarPosts, ehResultado, pareceChamada, semTags, normalizarPost };
