// Testes das fontes LATAM institucionais (item 1 do diagnóstico de 19/12/2026).
// Nenhum teste bate na rede: HTML e JSON são amostras coladas da resposta real
// (19/12/2026) e o fetch é substituído por stub.

const test = require('node:test');
const assert = require('node:assert');

const fadea = require('../parsers/fadea');
const { filtrarPosts, normalizarPost, semTags, ehResultado } = require('../parsers/lib/wp-rest');
const { criarParserWp } = require('../parsers/lib/wp-institucional');

const HTML_FADEA = `
<div class="concursos-grid">
  <a href="https://fadea.org.ar/?concurso=concurso-nacional-de-ideas-ciudad-8" class="concurso-item-link">
    <div class="concurso-item"><div class="concurso-imagen"><img src="https://fadea.org.ar/wp-content/uploads/2026/12/capa-ciudad8-240x300.jpg" class="attachment-medium size-medium wp-post-image" alt="" /></div><div class="concurso-contenido">
      <h3 class="concurso-titulo">CONCURSO NACIONAL DE IDEAS | CIUDAD 8</h3>
      <div class="concurso-meta">
        <div class="concurso-organizador"><strong>Organizador:</strong> Sociedad Central de Arquitectos (SCA)</div>
        <div class="concurso-apertura"><strong>Apertura:</strong> 8 de noviembre de 2026</div>
        <div class="concurso-cierre"><strong>Cierre:</strong> 26 de febrero de 2027</div>
      </div>
    </div></div>
  </a>
  <a href="https://fadea.org.ar/?concurso=nuevo-hospital-pediatrico-san-luis" class="concurso-item-link">
    <div class="concurso-item"><div class="concurso-contenido">
      <h3 class="concurso-titulo">CONCURSO NACIONAL – Nuevo Hospital Pediátrico San Luis</h3>
      <div class="concurso-meta">
        <div class="concurso-organizador"><strong>Organizador:</strong> Gobierno de San Luis + Ministerio de Salud</div>
        <div class="concurso-cierre"><strong>Cierre:</strong> 1 de Febrero de 2027</div>
      </div>
    </div></div>
  </a>
</div>`;

test('fadea: extrai título, link, organizador e fecha de encerramento', () => {
  const itens = fadea.extrairDeHtml(HTML_FADEA);
  assert.equal(itens.length, 2);
  assert.equal(itens[0].titulo, 'CONCURSO NACIONAL DE IDEAS | CIUDAD 8');
  assert.equal(itens[0].link, 'https://fadea.org.ar/?concurso=concurso-nacional-de-ideas-ciudad-8');
  assert.equal(itens[0].promotor, 'Sociedad Central de Arquitectos (SCA)');
  assert.match(itens[0].textoBruto, /Cierre: 26 de febrero de 2027/);
  assert.equal(itens[1].promotor, 'Gobierno de San Luis + Ministerio de Salud');
  assert.equal(itens[0].imagem, 'https://fadea.org.ar/wp-content/uploads/2026/12/capa-ciudad8.jpg', 'miniatura vira o original sem sufixo de tamanho');
});

test('fadea: srcset presente escolhe o maior candidato', () => {
  const html = `<a href="https://fadea.org.ar/?concurso=x" class="concurso-item-link">
    <div class="concurso-imagen"><img src="https://x/a-240x300.jpg" srcset="https://x/a-240x300.jpg 240w, https://x/a.jpg 1200w" class="wp-post-image"></div>
    <h3 class="concurso-titulo">X</h3></a>`;
  assert.equal(fadea.extrairDeHtml(html)[0].imagem, 'https://x/a.jpg');
});

test('fadea: HTML sem grid devolve lista vazia (não quebra o enumerador)', () => {
  assert.deepEqual(fadea.extrairDeHtml('<html><body><p>sem concursos</p></body></html>'), []);
});

test('wp-rest: reconhece post de resultado e corta tag do título', () => {
  assert.ok(ehResultado('Ganadores de la XXX Bienal Colombiana'));
  assert.ok(ehResultado('Actas de deliberación y resultados disponibles'));
  assert.ok(!ehResultado('ENTREGA DE PROPUESTAS - CONCURSO COMEDOR ESCOLAR'), 'entrega de propostas é chamada, não resultado');
  assert.ok(!ehResultado('Concurso nuevo edificio del Museo Nacional del Ecuador'));
  assert.equal(semTags('<p>Concurso&hellip; <b>abierto</b></p>'), 'Concurso… abierto');
});

test('wp-rest: corte de ruído que usa a palavra convocatoria/concurso', () => {
  assert.equal(filtrarPosts([normalizarPost({ title: { rendered: 'CONVOCATORIA LABORAL | SEDAPAR' }, link: 'https://x/9' })], { exigirChamada: true }).length, 0);
  assert.equal(filtrarPosts([normalizarPost({ title: { rendered: 'Agenda de Interés – DICIEMBRE 2026' }, link: 'https://x/10' })], { exigirChamada: true }).length, 0);
  assert.equal(filtrarPosts([normalizarPost({ title: { rendered: 'Convocatoria Oficial: Proyectos de Infraestructura Educativa' }, link: 'https://x/11' })], { exigirChamada: true }).length, 1);
});

test('wp-rest: filtrarPosts corta resultado e, se exigido, exige chamada', () => {
  const posts = [
    normalizarPost({ title: { rendered: 'Concurso nuevo edificio del Museo Nacional del Ecuador' }, link: 'https://x/1', date: '2026-12-01T00:00:00' }),
    normalizarPost({ title: { rendered: 'Le Corbusier regresa a Bogotá: inauguración de la exposición' }, link: 'https://x/2', date: '2026-11-01T00:00:00' }),
    normalizarPost({ title: { rendered: 'Ganadores de la XXX Bienal' }, link: 'https://x/3', date: '2026-10-01T00:00:00' }),
    normalizarPost({ title: { rendered: 'CONCURSO DE IDEAS DISEÑO DE LA NUEVA SEDE QUITO TENIS Y GOLF CLUB' }, link: 'https://x/4', date: '2026-12-04T00:00:00' }),
  ];
  assert.deepEqual(filtrarPosts(posts, { exigirChamada: true }).map(p => p.link), ['https://x/1', 'https://x/4']);
  assert.equal(filtrarPosts(posts, { exigirChamada: false }).length, 3);
});

test('fábrica WP: parse devolve Concurso completo com id estável', async () => {
  const parser = criarParserWp({
    FONTE: 'exemplo.org', base: 'https://exemplo.org', local: 'Chile', categorias: [11],
  });
  const original = global.fetch;
  let urlChamada = null;
  global.fetch = async (url) => {
    urlChamada = String(url);
    return {
      ok: true,
      json: async () => ([
        { title: { rendered: 'Concurso de anteproyecto PDI Concepción' }, link: 'https://exemplo.org/a', date: '2026-12-01T00:00:00', excerpt: { rendered: '<p>Cierre 15/03/2027</p>' } },
        { title: { rendered: 'Resultados del concurso' }, link: 'https://exemplo.org/b', date: '2026-12-02T00:00:00', excerpt: { rendered: '' } },
      ]),
    };
  };
  try {
    const itens = await parser.parse();
    assert.equal(itens.length, 1);
    assert.match(urlChamada, /after=\d{4}-\d{2}-\d{2}T\d{2}%3A\d{2}%3A\d{2}/, 'after tem de ir como data-hora (WP devolve 400 com data pura)');
    assert.equal(itens[0].nome, 'Concurso de anteproyecto PDI Concepción');
    assert.equal(itens[0].local_projeto, 'Chile');
    assert.equal(itens[0].status_interno, 'monitorando');
    assert.deepEqual(itens[0].fontes, ['exemplo.org']);
    assert.match(itens[0].id, /^exem-\d{4}-[0-9a-f]{8}$/);
    assert.match(itens[0].datas.texto_bruto, /Cierre 15\/03\/2027/);
    assert.equal(itens[0].datas.entrega_fim, null, 'modo B: parser não extrai data');
    const segundo = await parser.parse();
    assert.equal(segundo[0].id, itens[0].id, 'id tem de ser estável entre execuções');
  } finally {
    global.fetch = original;
  }
});

test('fábrica WP: fonte que responde erro derruba só ela mesma', async () => {
  const parser = criarParserWp({ FONTE: 'fora.org', base: 'https://fora.org', local: 'Peru' });
  const original = global.fetch;
  global.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
  try {
    await assert.rejects(() => parser.parse(), /503/);
  } finally {
    global.fetch = original;
  }
});
