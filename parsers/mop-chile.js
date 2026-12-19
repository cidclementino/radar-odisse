// Parser: Dirección de Arquitectura del MOP — Chile (arquitectura.mop.gob.cl).
//
// O MOP é o canal chileno de concurso de anteproyecto de obra pública: o
// vencedor recebe o contrato de projeto do edifício (PDI Concepción, Archivo y
// Biblioteca Regional de Punta Arenas). Não há categoria de concurso na REST
// API, então a busca é por termo e o título tem de ser de chamada — o arquivo do
// site é antigo e cheio de notícia institucional, daí a janela curta.

const { criarParserWp } = require('./lib/wp-institucional');

module.exports = criarParserWp({
  FONTE: 'arquitectura.mop.gob.cl',
  base: 'https://arquitectura.mop.gob.cl',
  local: 'Chile',
  busca: 'concurso',
  exigirChamada: true,
  desdeDias: 400,
});
