// Parser: Colegio de Arquitectos del Perú (cap.org.pe).
//
// As categorias de concurso do CAP estão vazias na prática (5 "concursos
// vigentes" com 2 posts, um deles um curso); os comunicados de concurso saem na
// categoria de notícias nacional. Por isso a leitura é por busca no site, com
// filtro de título e corte de resultado/vaga de emprego.
//
// O CAP publica concurso real de projeto sob o regulamento nacional de concursos
// arquitetônicos, além das chamadas da Bienal.

const { criarParserWp } = require('./lib/wp-institucional');

module.exports = criarParserWp({
  FONTE: 'cap.org.pe',
  base: 'https://cap.org.pe',
  local: 'Peru',
  busca: 'concurso',
  exigirChamada: true,
});
