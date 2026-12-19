// Parser: Colegio de Arquitectos del Ecuador — Provincial Pichincha (cae.org.ec).
//
// A categoria 11 ("concursos") está parada desde 2025-10; os concursos novos
// saem na categoria de notícias (foi assim com a sede do Quito Tenis y Golf
// Club). Por isso a leitura é por busca no site, com filtro de título.

const { criarParserWp } = require('./lib/wp-institucional');

module.exports = criarParserWp({
  FONTE: 'cae.org.ec',
  base: 'https://www.cae.org.ec',
  local: 'Equador',
  busca: 'concurso',
  exigirChamada: true,
});
