#!/usr/bin/env node
// Mãos do agente Hermes no Radar. Duas ações (env ACAO):
//   ler     — GET /api/concursos e grava out/concursos.json
//   aplicar — lê data/agente/patches.json ([{ id, motivo?, body }]) e faz PATCH /api/concursos/:id.
//             Com DRY=1 só valida e mostra o que faria. Ao final relê o registro (out/concursos-depois.json).
// Só aceita no body: datas, link_oficial, status_interno (o que o PATCH do Worker já suporta).
// Secrets chegam por env (WORKER_URL, SENHA); nunca são impressos.
const fs = require('fs');

const BASE = (process.env.WORKER_URL || '').replace(/\/+$/, '');
const SENHA = process.env.SENHA || '';
const ACAO = process.env.ACAO || 'ler';
const DRY = process.env.DRY === '1';
const ARQUIVO = process.env.PATCHES || 'data/agente/patches.json';
const PERMITIDOS = new Set(['datas', 'link_oficial', 'status_interno', 'campos']);
const ID_OK = /^[a-z]+-\d{4}-[0-9a-f]{8}$/;

function falhar(msg) { console.error('::error::' + msg); process.exit(1); }
if (!BASE || !SENHA) falhar('Faltam os secrets RADAR_WORKER_URL e/ou RADAR_SENHA.');

async function chamar(metodo, caminho, corpo) {
  const r = await fetch(BASE + caminho, {
    method: metodo,
    headers: { Authorization: `Bearer ${SENHA}`, ...(corpo ? { 'Content-Type': 'application/json' } : {}) },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  const texto = await r.text();
  let dados; try { dados = JSON.parse(texto); } catch { dados = texto; }
  return { status: r.status, ok: r.ok, dados };
}

async function ler(destino) {
  const r = await chamar('GET', '/api/concursos');
  if (!r.ok || !Array.isArray(r.dados)) falhar(`GET /api/concursos falhou (${r.status}).`);
  fs.mkdirSync('out', { recursive: true });
  fs.writeFileSync(destino, JSON.stringify(r.dados, null, 1));
  console.log(`${r.dados.length} concursos -> ${destino}`);
  return r.dados;
}

function validar(patches) {
  if (!Array.isArray(patches)) falhar(`${ARQUIVO} deve ser uma lista.`);
  patches.forEach((p, i) => {
    if (!p || !ID_OK.test(p.id || '')) falhar(`item ${i}: id inválido.`);
    const chaves = Object.keys(p.body || {});
    if (!chaves.length) falhar(`${p.id}: body vazio.`);
    for (const k of chaves) if (!PERMITIDOS.has(k)) falhar(`${p.id}: campo '${k}' não permitido (use ${[...PERMITIDOS].join(', ')}).`);
  });
}

(async () => {
  if (ACAO === 'ler') { await ler('out/concursos.json'); return; }
  if (ACAO !== 'aplicar') falhar(`ACAO desconhecida: ${ACAO}`);

  const patches = JSON.parse(fs.readFileSync(ARQUIVO, 'utf8'));
  validar(patches);
  console.log(`${patches.length} patches${DRY ? ' (DRY: nada será gravado)' : ''}`);
  const antes = await ler('out/concursos-antes.json');
  const porId = new Map(antes.map(c => [c.id, c]));
  const resultados = [];
  let falhas = 0;
  for (const p of patches) {
    if (!porId.has(p.id)) { console.log(`PULA ${p.id}: não existe no registro`); resultados.push({ id: p.id, status: 'inexistente' }); falhas++; continue; }
    if (DRY) { console.log(`DRY  ${p.id} ${JSON.stringify(p.body)}`); resultados.push({ id: p.id, status: 'dry' }); continue; }
    const r = await chamar('PATCH', `/api/concursos/${encodeURIComponent(p.id)}`, p.body);
    console.log(`${r.ok ? 'OK  ' : 'ERRO'} ${p.id} -> ${r.status}${r.ok ? '' : ' ' + JSON.stringify(r.dados)}`);
    if (!r.ok) falhas++;
    resultados.push({ id: p.id, status: r.status });
  }
  fs.writeFileSync('out/aplicado.json', JSON.stringify(resultados, null, 1));
  if (!DRY) await ler('out/concursos-depois.json');
  if (falhas) falhar(`${falhas} patch(es) não aplicados.`);
})().catch(e => falhar(e.message));
