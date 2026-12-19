// Radar Odisse — modo B: os parsers só ENUMERAM candidatos (id, nome, fonte, link da publicação).
// Nenhum campo extraído por regex sai daqui e nada é enviado ao Worker: a análise e a gravação
// são do agente (ver BRIEFING.md, "Rodada semanal do agente"). Saída: out/candidatos.json
//
// Uso: node scripts/enumerar-candidatos.js
const fs = require('fs');
const parsers = require('../parsers');

async function main() {
  const porId = new Map();
  const contagem = {};
  const falhas = [];

  for (const parser of parsers) {
    try {
      const itens = await parser.parse(new Set());
      contagem[parser.FONTE] = itens.length;
      console.log(`[${parser.FONTE}] ${itens.length} itens`);
      for (const c of itens) {
        if (!c || !c.id || porId.has(c.id)) continue;
        porId.set(c.id, { id: c.id, nome: c.nome, fonte: (c.fontes && c.fontes[0]) || parser.FONTE, fonte_url_original: c.fonte_url_original });
      }
    } catch (err) {
      // uma fonte fora do ar não derruba as outras
      falhas.push(parser.FONTE);
      console.error(`[${parser.FONTE}] falhou:`, err.message);
    }
  }

  const lista = [...porId.values()].sort((a, b) =>
    String(a.fonte).localeCompare(String(b.fonte)) || String(a.nome).localeCompare(String(b.nome)));
  fs.mkdirSync('out', { recursive: true });
  fs.writeFileSync('out/candidatos.json', JSON.stringify(lista, null, 1));
  console.log(`Total: ${lista.length} candidatos únicos -> out/candidatos.json` + (falhas.length ? ` (fontes com falha: ${falhas.join(', ')})` : ''));
  if (!lista.length) process.exit(1);
}

main().catch(err => { console.error('Erro fatal:', err); process.exit(1); });
