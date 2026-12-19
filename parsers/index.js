// Registro central de parsers. Cada parser exporta `{ parse, FONTE }`,
// onde `parse()` retorna uma Promise<Concurso[]> já normalizado.
//
// Pra adicionar uma nova fonte (ArchDaily, espacodearquitetura, iab.org.br):
// crie parsers/<fonte>.js seguindo o mesmo contrato de
// parsers/concursosdeprojeto.js e registre aqui.
//
// competitionsarchi.js aceita um parâmetro opcional em `parse(idsConhecidos)`
// pra pular fetch de detalhe de itens já cadastrados — ver
// scripts/enumerar-candidatos.js (recebe o Set de ids conhecidos, lido de data/agente/ids-conhecidos.json).

module.exports = [
  require('./concursosdeprojeto'),
  require('./competitionsarchi'),
  require('./bustler'),
  require('./iab'), // IAB nacional e departamentos estaduais (ver parsers/iab.js)
  require('./vitruvius'), // seção parada desde mai/2024; fica ligada caso volte
];
