// Datas de concursos: intervalo numérico (janela de inscrição) e "até dd/mm/aaaa – Entrega".
// Texto real: concursosdeprojeto.org, "Concurso – Museu de Arte da Barra – Salvador" (2026-12-02).
// Rodar: npm test

const test = require('node:test');
const assert = require('node:assert/strict');
const { extractDates } = require('../parsers/lib/normalize');

const TEXTO_MUBA = 'Objeto: Concurso (chamada aberta) para selecionar o estudo preliminar de arquitetura do futuro Museu de Arte da Barra (MUBA), em Salvador (BA). Promoção e Organização: Instituto Pedra Quem pode participar: Profissionais habilitados, nos termos do edital. Tipo de concurso:Nacional, aberto, em uma etapa. Cronograma:01/12/2026 a 05/02/2027 – Inscrições até 14/03/2027 – Entrega das propostas 15/03 – 02/04/2027 Julgamento';

test('intervalo dd/mm/aaaa a dd/mm/aaaa: inscrição termina na segunda data (MUBA)', () => {
  const r = extractDates(TEXTO_MUBA.slice(0, 500));
  assert.equal(r.inscricao_fim, '2027-02-05');
  assert.equal(r.entrega_fim, '2027-03-14');
});

test('"até dd/mm/aaaa – Entrega" vira entrega_fim', () => {
  assert.equal(extractDates('Entrega das propostas até 14/03/2027').entrega_fim, '2027-03-14');
  assert.equal(extractDates('até 14/03/2027 – Entrega das propostas').entrega_fim, '2027-03-14');
});

test('data única dd/mm/aaaa continua sendo inscrição (comportamento antigo)', () => {
  assert.equal(extractDates('Inscrições até 20/07/2026').inscricao_fim, '2026-07-20');
});

test('registration em inglês tem prioridade sobre o intervalo', () => {
  const r = extractDates('Registration: 20th July 2026. Also 01/06/2026 a 02/06/2026');
  assert.equal(r.inscricao_fim, '2026-07-20');
});
