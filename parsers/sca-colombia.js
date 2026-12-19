// Parser: Sociedad Colombiana de Arquitectos (sociedadcolombianadearquitectos.org).
//
// Categoria 701 ("concursos") da REST API. Traz o concurso nacional e os
// regionais (ex. comedor escolar de Lebrija), além das bienais — o filtro corta
// resultado/premiação e exige sinal de chamada no título.

const { criarParserWp } = require('./lib/wp-institucional');

module.exports = criarParserWp({
  FONTE: 'sociedadcolombianadearquitectos.org',
  base: 'https://sociedadcolombianadearquitectos.org',
  local: 'Colômbia',
  categorias: [701],
  exigirChamada: true,
});
