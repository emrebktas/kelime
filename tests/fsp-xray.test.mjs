import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { splitBefund, xrayFor, aiCase } from '../web/js/fsp-xray.js';

const json = (f) => JSON.parse(readFileSync(new URL(`../web/content/${f}`, import.meta.url), 'utf8'));
const data = json('fsp-xray.json');

test('splitBefund: röntgen ve klinik bulgu ayrılır', () => {
  assert.deepEqual(splitBefund('Zahnfilm Regio 46: Karies. Periapikal o. B. Klinisch: Kältetest positiv. Perkussion negativ.'),
    { roentgen: 'Zahnfilm Regio 46: Karies. Periapikal o. B.', klinisch: 'Klinisch: Kältetest positiv. Perkussion negativ.' });
});
test('splitBefund: klinik önce gelse de röntgen ayrılır', () => {
  const r = splitBefund('Klinisch: Schliffacetten. Palpation: druckdolent. Maximale Mundöffnung 44 mm. OPG: Kondylen ohne Befund.');
  assert.equal(r.roentgen, 'OPG: Kondylen ohne Befund.');
  assert.match(r.klinisch, /^Klinisch: .*44 mm\.$/);
});
test('splitBefund: yalnız klinik / boş', () => {
  assert.equal(splitBefund('Klinische Bilder: Diastemata. Klinisch: fest.').roentgen, '');
  assert.deepEqual(splitBefund(undefined), { roentgen: '', klinisch: '' });
});
test('splitBefund: tüm vakalarda metin kaybolmaz', () => {
  for (const c of [...json('fsp-cases.json').cases, ...json('fsp-bayern.json').cases]) {
    const r = splitBefund(c.xray);
    assert.equal((r.roentgen + r.klinisch).replace(/\s/g, '').length, c.xray.replace(/\s/g, '').length, c.id);
  }
});
test('xrayFor: eşleşme yoksa null', () => {
  assert.equal(xrayFor(data, 'yok'), null);
  assert.equal(xrayFor(null, 'perikoronitis-38'), null);
  assert.ok(xrayFor(data, 'perikoronitis-38').file);
});
test('aiCase: görüntü bilgisi eklenir, özgün vaka değişmez', () => {
  const c = { title: 'x' };
  assert.match(aiCase(data, 'perikoronitis-38', c).bild, /38/);
  assert.equal(c.bild, undefined);
  assert.equal(aiCase(data, 'yok', c), c);
});
test('görüntü kayıtları: dosya, lisans ve kaynak tam; eşlenen vakada röntgen bulgusu var', () => {
  const cases = new Map([...json('fsp-cases.json').cases, ...json('fsp-bayern.json').cases].map((c) => [c.id, c]));
  const sw = readFileSync(new URL('../web/sw.js', import.meta.url), 'utf8');
  const used = new Set();
  for (const [id, m] of Object.entries(data.cases)) {
    assert.ok(data.images[m.img], id);
    used.add(m.img);
    if (!id.startsWith('kb-')) assert.ok(splitBefund(cases.get(id)?.xray).roentgen, id);
  }
  for (const [k, im] of Object.entries(data.images)) {
    assert.ok(used.has(k), `kullanılmıyor: ${k}`);
    assert.ok(existsSync(new URL(`../web/content/xray/${im.file}`, import.meta.url)), im.file);
    assert.ok(sw.includes(`content/xray/${im.file}`), `sw.js: ${im.file}`);
    for (const f of ['art', 'zeigt', 'credit', 'license', 'source']) assert.ok(im[f], `${k}.${f}`);
    assert.match(im.license, /^(CC0|Public domain|CC BY(-SA)?( \d\.\d)?)$/);
    assert.match(im.source, /^https:\/\//);
  }
});
