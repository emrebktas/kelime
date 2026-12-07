// Deneme sınavı: DOM'suz saf hesaplar (Node ile test edilir).

// IELTS yuvarlaması: kesir < .25 → aşağı tam, < .75 → .5, ≥ .75 → yukarı tam.
export function ieltsRound(x) {
  const n = Math.floor(x);
  const f = x - n;
  if (f < 0.25) return n;
  if (f < 0.75) return n + 0.5;
  return n + 1;
}

// Writing bandı: Task 2 iki kat ağırlıklı.
export function writingBand(t1, t2) {
  if (t1 == null || t2 == null) return null;
  return ieltsRound((t1 + 2 * t2) / 3);
}

// Genel band: bölüm bandlarının ortalaması.
export function overallBand(bands) {
  if (!bands.length || bands.some((b) => b == null)) return null;
  return ieltsRound(bands.reduce((a, b) => a + b, 0) / bands.length);
}

const TITLE_RE = /^Cambridge (\d+) · (Listening|Reading|Writing) Test (\d+)$/;

export function parseSetTitle(title) {
  const m = TITLE_RE.exec(String(title || '').trim());
  if (!m) return null;
  return { book: Number(m[1]), test: Number(m[3]), kind: m[2].toLowerCase() };
}

// Başlıklardan deneme setlerini çıkarır; kitap, sonra test numarasına göre sıralı.
export function mockSets(tests) {
  const map = new Map();
  for (const t of tests || []) {
    const p = parseSetTitle(t.title);
    if (!p) continue;
    const key = `${p.book}-${p.test}`;
    let s = map.get(key);
    if (!s) {
      s = { key, book: p.book, test: p.test, label: `Cambridge ${p.book} · Test ${p.test}` };
      map.set(key, s);
    }
    if (!s[p.kind]) s[p.kind] = t.id;
  }
  const out = [...map.values()];
  for (const s of out) s.complete = !!(s.listening && s.reading && s.writing);
  out.sort((a, b) => a.book - b.book || a.test - b.test);
  return out;
}

const IMG_RE = /^data:image\/(jpeg|png|webp);base64,/;

export function normalizeWriting(raw) {
  let o = raw;
  if (typeof raw === 'string') {
    try { o = JSON.parse(raw); } catch { throw new Error('Writing dosyası geçerli bir JSON değil.'); }
  }
  if (!o || typeof o !== 'object') throw new Error('Writing dosyası boş.');
  const p1 = String(o.task1?.prompt || '').trim();
  const p2 = String(o.task2?.prompt || '').trim();
  const img = String(o.task1?.image || '');
  if (!p1) throw new Error('Task 1 sorusu boş.');
  if (!IMG_RE.test(img)) throw new Error('Task 1 görseli eksik ya da biçimi yanlış (jpeg/png/webp data URL olmalı).');
  if (!p2) throw new Error('Task 2 sorusu boş.');
  return {
    format: 'kelime-writing', version: 1, kind: 'writing',
    title: String(o.title || 'Writing testi').trim(),
    source: String(o.source || '').trim(),
    minutes: 60,
    task1: { prompt: p1, image: img },
    task2: { prompt: p2 },
  };
}

const NEXT = { listening: 'reading', reading: 'writing', writing: 'scoring' };
export function stageAfter(stage) { return NEXT[stage]; }
