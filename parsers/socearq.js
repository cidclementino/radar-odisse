// Parser: Sociedad Central de Arquitectos — Argentina (socearq.org).
//
// Os concursos da SCA são um tipo de post próprio (`/Concurso/` no site,
// `concurso` na REST API), com data de publicação — por isso a leitura é por
// REST e não pelo arquivo HTML, que lista tudo desde 2024 sem data.
//
// Complementa a FADEA: a federação agrega os provinciais; a SCA publica os
// nacionais que ela mesma organiza (Identidad BA, Avenidas Porteñas, Trambus).

const { criarParserWp } = require('./lib/wp-institucional');

module.exports = criarParserWp({
  FONTE: 'socearq.org',
  base: 'https://socearq.org',
  tipoPost: 'concurso',
  local: 'Argentina',
  exigirChamada: false, // o tipo de post já é concurso; o filtro de resultado continua ativo
});
