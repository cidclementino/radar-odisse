// Radar Odisse — modo B: os parsers só ENUMERAM candidatos (id, nome, fonte, link da publicação).
// Nenhum campo extraído por regex sai daqui e nada é enviado ao Worker: a análise e a gravação
// são do agente (ver BRIEFING.md, "Rodada semanal do agente"). Saída: out/candidatos.json
//
// Filtro de conhecidos: lê data/agente/ids-conhecidos.json (gerado pelo agente a partir do registro,
// com scripts/atualizar-ids-conhecidos.js). O Set de ids vai para os parsers que sabem pular o fetch
// de detalhe (competitions.archi) e o resultado é filtrado por id e por URL da publicação.
//
// Uso: node scripts/enumerar-candidatos.js
const fs = require('fs');
const parsers = require('../parsers');

const ARQ_CONHECIDOS = 'data/agente/ids-conhecidos.json';
function lerConhecidos() {
  try {
    const j = JSON.parse(fs.readFileSync(ARQ_CONHECIDOS, 'utf8'));
    return { ids: new Set(j.ids || []), urls: new Set(j.urls || []) };
  } catch {
    console.log(`Sem ${ARQ_CONHECIDOS}: nada filtrado.`);
    return { ids: new Set(), urls: new Set() };
  }
}

async function main() {
  const conhecidos = lerConhecidos();
  console.log(`${conhecidos.ids.size} id(s) e ${conhecidos.urls.size} URL(s) já conhecidos.`);
  let filtrados = 0;
  const porId = new Map();
  const contagem = {};
  const falhas = [];

  for (const parser of parsers) {
    try {
      // trava de segurança: uma fonte que não responde não segura as outras (8 min por parser)
      const itens = await Promise.race([
        parser.parse(conhecidos.ids),
        new Promise((_, rej) => setTimeout(() => rej(new Error('tempo esgotado (8 min)')), 8 * 60 * 1000).unref()),
      ]);
      contagem[parser.FONTE] = itens.length;
      console.log(`[${parser.FONTE}] ${itens.length} itens`);
      for (const c of itens) {
        if (!c || !c.id || porId.has(c.id)) continue;
        if (conhecidos.ids.has(c.id) || conhecidos.urls.has(c.fonte_url_original)) { filtrados++; continue; }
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
  console.log(`${filtrados} item(ns) já no registro filtrado(s).`);
  console.log(`Total: ${lista.length} candidatos novos -> out/candidatos.json` + (falhas.length ? ` (fontes com falha: ${falhas.join(', ')})` : ''));
  if (falhas.length === parsers.length) process.exit(1); // nenhum candidato novo é normal; todas as fontes falhando não
}

main().then(() => process.exit(0)).catch(err => { console.error('Erro fatal:', err); process.exit(1); });
