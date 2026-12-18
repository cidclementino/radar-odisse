// Worker: leitura e conserto de datas (worker/datas.js). Rodar: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { datasDoTexto, repararDatas } from '../worker/datas.js';

const TEXTO_MUBA = 'Cronograma:01/12/2026 a 05/02/2027 – Inscrições até 14/03/2027 – Entrega das propostas 15/03 – 02/04/2027 Julgamento';

test('datasDoTexto lê o intervalo do MUBA (fim da janela e entrega)', () => {
  assert.deepEqual(datasDoTexto(TEXTO_MUBA), { inscricao_fim: '2027-02-05', entrega_fim: '2027-03-14' });
});

test('repararDatas corrige inscricao_fim gravada com a data de abertura', () => {
  const c = { id: 'x', datas: { inscricao_fim: '2026-12-01', entrega_fim: null, texto_bruto: TEXTO_MUBA } };
  const novo = repararDatas(c);
  assert.ok(novo, 'devia consertar');
  assert.equal(novo.datas.inscricao_fim, '2027-02-05');
  assert.equal(novo.datas.entrega_fim, '2027-03-14');
});

// handleReparar (worker/index.js) pula datas_manuais antes de chamar repararDatas; aqui só
// confirma que o conserto da data de inscrição, sozinho, não reescreve valor corrigido à mão.
test('repararDatas não troca inscricao_fim quando marcado como manual', () => {
  const c = { id: 'x', datas_manuais: true, datas: { inscricao_fim: '2026-12-01', entrega_fim: null, texto_bruto: TEXTO_MUBA } };
  const novo = repararDatas(c);
  assert.equal(novo?.datas.inscricao_fim ?? '2026-12-01', '2026-12-01');
});

test('repararDatas devolve null quando já está certo', () => {
  const c = { id: 'x', datas: { inscricao_fim: '2027-02-05', entrega_fim: '2027-03-14', texto_bruto: TEXTO_MUBA } };
  assert.equal(repararDatas(c), null);
});
