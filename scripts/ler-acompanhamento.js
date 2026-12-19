#!/usr/bin/env node
// Releitura de acompanhamento, rodada pelo agente (sem secrets, não fala com o Worker).
// Uso: node scripts/ler-acompanhamento.js <concursos.json> [--dias 6]
// Seleciona concursos 'acompanhando'/'inscrito' com link_oficial cuja leitura (acompanhamento.lido_em)
// é nula ou tem mais de N dias, lê o site oficial (+ até 3 páginas relacionadas) com js/extrair-site.js
// e grava out/patches-acompanhamento.json no formato do radar-agente.js. O agente confere cada
// leitura antes de copiar para data/agente/patches.json.
const fs = require('fs');
const { extrairSite, juntar } = require('../js/extrair-site.js');

const args = process.argv.slice(2);
const i = args.indexOf('--dias');
const arquivo = args.find((a, k) => !a.startsWith('--') && (i < 0 || k !== i + 1));
const DIAS = i >= 0 ? Number(args[i + 1]) : 6;
if (!arquivo || !(DIAS >= 0)) { console.error('Uso: node scripts/ler-acompanhamento.js <concursos.json> [--dias 6]'); process.exit(1); }

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36';
const antigo = iso => !iso || Date.now() - new Date(iso).getTime() > DIAS * 86400000;

async function baixar(url) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 15000);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'text/html' }, redirect: 'follow', signal: ctrl.signal });
    if (!res.ok) throw new Error(`o site respondeu ${res.status}`);
    const tipo = res.headers.get('content-type') || '';
    if (!/html|xml/i.test(tipo)) throw new Error(`o endereço não é uma página (${tipo || 'sem tipo'})`);
    return { html: await res.text(), url: res.url };
  } finally { clearTimeout(t); }
}

/** lê o site oficial e até 3 páginas relacionadas; devolve { site, erro } */
async function lerSite(link) {
  try {
    const { html, url } = await baixar(link);
    const principal = extrairSite(html, url);
    const outras = [];
    for (const rel of (principal.relacionadas || []).slice(0, 3)) {
      try { const p = await baixar(rel); outras.push(extrairSite(p.html, p.url)); } catch { /* relacionada que não abre não impede o resto */ }
    }
    return { site: juntar([principal, ...outras]), erro: null };
  } catch (err) {
    return { site: null, erro: err.name === 'AbortError' ? 'o site demorou demais para responder' : err.message };
  }
}

(async () => {
  const concursos = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
  const fila = concursos.filter(c => ['acompanhando', 'inscrito'].includes(c.status_interno)
    && c.link_oficial && antigo(c.acompanhamento?.lido_em));
  console.log(`${fila.length} concurso(s) para rereler (limite ${DIAS} dias).`);
  const patches = [];
  for (const c of fila) {
    const { site, erro } = await lerSite(c.link_oficial);
    const lido_em = new Date().toISOString();
    // em caso de erro mantém a leitura anterior (site) e só registra o erro e o horário
    const acompanhamento = { ...(c.acompanhamento || {}), lido_em, erro, ...(site ? { site } : {}) };
    patches.push({ id: c.id, motivo: `releitura de acompanhamento (${DIAS} dias)`, body: { acompanhamento } });
    const n = site ? `${(site.datas || []).length} datas, ${(site.premios || []).length} prêmios` : '—';
    console.log(`- ${c.id} ${lido_em} ${erro ? `ERRO: ${erro}` : n}`);
  }
  fs.mkdirSync('out', { recursive: true });
  fs.writeFileSync('out/patches-acompanhamento.json', JSON.stringify(patches, null, 1));
  console.log(`${patches.length} patch(es) -> out/patches-acompanhamento.json`);
})().catch(e => { console.error(e); process.exit(1); });
