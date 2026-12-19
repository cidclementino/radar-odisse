#!/usr/bin/env node
// Gera data/agente/ids-conhecidos.json a partir do registro lido (inclui descartados).
// Uso: node scripts/atualizar-ids-conhecidos.js <concursos.json>
const fs = require('fs');
const arq = process.argv[2];
if (!arq) { console.error('Uso: node scripts/atualizar-ids-conhecidos.js <concursos.json>'); process.exit(1); }
const reg = JSON.parse(fs.readFileSync(arq, 'utf8'));
if (!Array.isArray(reg) || !reg.length) { console.error('registro vazio ou inválido'); process.exit(1); }
const ids = [...new Set(reg.map(c => c.id))].sort();
const urls = [...new Set(reg.map(c => c.fonte_url_original).filter(Boolean))].sort();
fs.mkdirSync('data/agente', { recursive: true });
fs.writeFileSync('data/agente/ids-conhecidos.json', JSON.stringify({ gerado_em: new Date().toISOString(), ids, urls }, null, 0));
console.log(`${ids.length} ids, ${urls.length} URLs -> data/agente/ids-conhecidos.json`);
