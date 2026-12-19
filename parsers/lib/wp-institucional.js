// Fábrica de parser para as fontes institucionais LATAM que rodam WordPress.
//
// Todas têm a mesma forma: uma categoria ("concursos", "concursos vigentes") ou
// uma busca no site, e um fluxo de notícias em volta. A fábrica concentra o que
// é comum — requisição, corte por data, filtro de resultado, geração de id — e
// cada fonte fica com um arquivo curto só com a configuração.
//
// Regra do modo B: enumera, não extrai campo. `datas` e `premio` ficam null; o
// resumo do post vai para `texto_bruto` como pista para o agente, que confere na
// página e grava com trecho literal.

const { postsWp, filtrarPosts } = require('./wp-rest');

const DIAS_PADRAO = 365;

/**
 * @param {object} cfg
 * @param {string} cfg.FONTE domínio da fonte (define o prefixo do id)
 * @param {string} cfg.base URL do site (ex. 'https://cap.org.pe')
 * @param {string} cfg.local país/região do projeto para `local_projeto`
 * @param {number[]} [cfg.categorias] ids de categoria do WordPress (OR)
 * @param {string} [cfg.busca] termo de busca no site
 * @param {string} [cfg.tipo] 'nacional' | 'internacional'
 * @param {number} [cfg.desdeDias] janela de publicação considerada
 * @param {boolean} [cfg.exigirChamada] exige sinal de concurso no título
 */
function criarParserWp(cfg) {
  const {
    FONTE, base, local, categorias, busca, tipoPost = 'posts',
    tipo = 'nacional', desdeDias = DIAS_PADRAO, exigirChamada = true,
  } = cfg;

  if (!FONTE || !base) throw new Error('criarParserWp: FONTE e base são obrigatórios');

  async function parse() {
    // WordPress exige data-hora completa em `after`; só a data devolve 400.
    const depois = new Date(Date.now() - desdeDias * 86400000).toISOString().slice(0, 19);
    const params = { after: depois, per_page: '50' };
    if (categorias?.length) params.categories = categorias.join(',');
    if (busca) params.search = busca;

    const posts = await postsWp(base, params, tipoPost);
    const candidatos = filtrarPosts(posts, { exigirChamada });
    const agora = new Date().toISOString();

    return candidatos.map(p => ({
      id: require('./normalize').generateId(FONTE, p.link, p.titulo),
      nome: p.titulo,
      promotor: null,
      local_projeto: local || null,
      destinado_a: null,
      escopo: ['arquitetura'],
      tipo,
      imagem_url: null,
      premio: null,
      inscricao: { gratuita: null, custo: null, obs: null },
      banca_definida: null,
      banca_obs: null,
      datas: { inscricao_fim: null, entrega_fim: null, resultado_previsto: null, texto_bruto: p.resumo || null },
      link_oficial: p.link,
      status_interno: 'monitorando',
      motivo_descarte: null,
      fontes: [FONTE],
      fonte_url_original: p.link,
      coletado_em: agora,
      atualizado_em: agora,
    }));
  }

  return { parse, FONTE };
}

module.exports = { criarParserWp };
