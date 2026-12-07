# IELTS Deneme Sınavı Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Listening → Reading → Writing'i tek oturumda, katı sürelerle çalıştıran ve sayfa kapanınca kaldığı yerden süren bir deneme sınavı.

**Architecture:** Saf hesaplar `web/js/mock-core.js`'de (Node ile test edilir). Akış, görünümler ve kilitler `web/js/mock.js`'de (`initMock(ctx)` kalıbı). Listening ve Reading mevcut test ekranında çalışır; mock.js üstüne sınav çubuğu koyar ve kontrolleri gizler. Writing için mock.js kendi ekranını çizer, yazıları normal essay olarak kaydeder. Writing soruları `reading_tests` tablosunda `content.kind = 'writing'` satırları olarak durur.

**Tech Stack:** Düz ES modülleri (derleme yok), IndexedDB store (`store.js`), Supabase senkron, Node 20+ `node --test` (yalnız saf modül için).

**Spec:** `docs/superpowers/specs/2026-12-07-ielts-mock-design.md`

## Global Constraints

- Arayüz metinleri, yorumlar ve commit mesajları Türkçe; commit sonu: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Migration yok, edge function değişikliği yok.
- Cambridge içeriği (Writing soruları dahil) hiçbir izlenen dosyaya girmez; `writing-tests/` gitignore'a eklenir. Seçerek stage: `git add web/ tests/ docs/ .gitignore`, asla `git add -A`.
- CSP `script-src 'self'`: dış kütüphane yok.
- Renkler `ds.css` token'larından; sabit renk yok.
- `web/sw.js`: `CACHE` → `'kelime-v60'`; `js/mock.js`, `js/mock-core.js`, `mock.css` `ASSETS`'e eklenir.
- Deneme seti eşleşmesi başlık deseniyle: `/^Cambridge (\d+) · (Listening|Reading|Writing) Test (\d+)$/`.
- Süreler: Reading 60 dk, Writing 60 dk (mutlak bitiş zamanı, `Date.now()` tabanlı); Listening mevcut sınav modu + 2 dk gözden geçirme.
- Writing bandı = (T1 + 2×T2)/3; genel = üç bandın ortalaması; ikisi de IELTS yuvarlaması (kesir < .25 → aşağı .0, < .75 → .5, ≥ .75 → yukarı tam).
- Oturum: `localStorage['kelime.mock']`.

## Review Focus

1. Reading/Writing süresi sayfa kapalıyken dolarsa: açılışta bölüm hemen biter ve sonraki bölüm (ya da sonuç) açılır; süre negatif görünmez.
2. Listening'de ses klasörü izni yenilemeden sonra düşerse: sınav duraklar, devam kartı görünür, pratik moduna geçiş düğmesi görünmez.
3. Deneme sürerken Esc, Android geri tuşu, kenar çubuğu ve `data-act` gezinmeleri sınavı bozmaz; yalnız "Denemeyi bırak" (onaylı) çıkarır.
4. Yapay zekâ raporu başarısız olursa (kota, ağ): sonuç sayfası Writing'i "rapor bekliyor" gösterir, "Yeniden dene" çalışır, L/R bandları yine görünür.
5. Seçilen testte önceki cevap/sonuç varsa: başlatma onayında söylenir ve başlangıçta sıfırlanır; deneme sonrası bölümün işaretli incelemesi açılır.

---

### Task 1: Saf hesaplar (`mock-core.js`)

**Files:**
- Create: `web/js/mock-core.js`
- Test: `tests/mock-core.test.mjs`

**Interfaces:**
- Produces:
  - `ieltsRound(x: number): number`
  - `writingBand(t1: number|null, t2: number|null): number|null` (biri null ise null)
  - `overallBand(bands: (number|null)[]): number|null` (biri null ise null)
  - `parseSetTitle(title: string): { book: number, test: number, kind: 'listening'|'reading'|'writing' } | null`
  - `mockSets(tests: {id, title}[]): { key: string, book, test, label: string, listening?: id, reading?: id, writing?: id, complete: boolean }[]` — kitap sonra test numarasına göre sıralı; `key = "17-2"`, `label = "Cambridge 17 · Test 2"`.
  - `normalizeWriting(raw: string|object): { format: 'kelime-writing', version: 1, kind: 'writing', title, source, minutes: 60, task1: { prompt, image }, task2: { prompt } }` — prompt boşsa ya da image `data:image/(jpeg|png|webp);base64,` ile başlamıyorsa anlaşılır Türkçe hata.
  - `stageAfter(stage: 'listening'|'reading'|'writing'): 'reading'|'writing'|'scoring'`

- [ ] **Step 1: Write the failing test**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ieltsRound, writingBand, overallBand, parseSetTitle, mockSets, normalizeWriting, stageAfter } from '../web/js/mock-core.js';

test('ieltsRound', () => {
  assert.equal(ieltsRound(6.125), 6); assert.equal(ieltsRound(6.25), 6.5); assert.equal(ieltsRound(6.625), 6.5); assert.equal(ieltsRound(6.75), 7);
});
test('writingBand: Task 2 iki kat', () => {
  assert.equal(writingBand(6, 7), 6.5);   // 20/3 = 6.67
  assert.equal(writingBand(7, 7), 7);
  assert.equal(writingBand(5.5, 7), 6.5); // 19.5/3 = 6.5
  assert.equal(writingBand(null, 7), null);
});
test('overallBand', () => {
  assert.equal(overallBand([7, 6.5, 6.5]), 6.5); // 6.67
  assert.equal(overallBand([7, 7.5, 6]), 7);     // 6.83
  assert.equal(overallBand([7, null, 6]), null);
});
test('parseSetTitle', () => {
  assert.deepEqual(parseSetTitle('Cambridge 17 · Reading Test 2'), { book: 17, test: 2, kind: 'reading' });
  assert.equal(parseSetTitle('Benim testim'), null);
});
test('mockSets', () => {
  const s = mockSets([
    { id: 'a', title: 'Cambridge 17 · Listening Test 2' }, { id: 'b', title: 'Cambridge 17 · Reading Test 2' },
    { id: 'c', title: 'Cambridge 17 · Writing Test 2' }, { id: 'd', title: 'Cambridge 15 · Reading Test 1' },
  ]);
  assert.deepEqual(s.map((x) => [x.key, x.complete]), [['15-1', false], ['17-2', true]]);
  assert.deepEqual([s[1].listening, s[1].reading, s[1].writing, s[1].label], ['a', 'b', 'c', 'Cambridge 17 · Test 2']);
});
test('normalizeWriting', () => {
  const w = normalizeWriting({ title: 'Cambridge 17 · Writing Test 2', task1: { prompt: 'P1', image: 'data:image/jpeg;base64,AAAA' }, task2: { prompt: 'P2' } });
  assert.equal(w.kind, 'writing'); assert.equal(w.minutes, 60);
  assert.throws(() => normalizeWriting({ title: 'x', task1: { prompt: '' }, task2: { prompt: 'P2' } }), /Task 1/);
});
test('stageAfter', () => {
  assert.equal(stageAfter('listening'), 'reading'); assert.equal(stageAfter('writing'), 'scoring');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/`
Expected: FAIL, `Cannot find module` ya da `does not provide an export`.

- [ ] **Step 3: Implement the exports above in `web/js/mock-core.js`** (DOM yok, import yok).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/`
Expected: tüm testler PASS.

- [ ] **Step 5: Commit**

```bash
git add web/js/mock-core.js tests/mock-core.test.mjs
git commit -m "Deneme sınavı: band hesapları ve set eşleştirme"
```

### Task 2: Writing testleri (yerel, gitignore'da)

**Files:**
- Modify: `.gitignore` (+ `writing-tests/`)
- Create (izlenmez): `writing-tests/wbuild.py`, `writing-tests/tasks.txt`, çıktı `writing-tests/cNN-tN.json` (14 T4, 15–19 T1–4 = 21 dosya)

**Interfaces:**
- Consumes: `reading-tests/build.py` `crop(book, page, box, width)` ve `PDF` haritası; OCR dosyaları (`rNN.json`, kitap 16 için `m16.json`) ve `reading-tests/tools/qd.py`.
- Produces: `normalizeWriting`'in kabul ettiği JSON; başlık `Cambridge N · Writing Test k`, `source: 'Cambridge IELTS N Academic'`.

- [ ] **Step 1:** `tasks.txt` biçimi: `book test | t1page x0 y0 x1 y1 | prompt1 || t2page | prompt2` (prompt metinleri OCR dökümünden düzeltilerek yazılır; Task 1 görseli yalnız grafik/şekil bölgesi).
- [ ] **Step 2:** `wbuild.py` her satırdan JSON yazar.
- [ ] **Step 3: Verify**

Run: `node -e "import('./web/js/mock-core.js').then(m=>{for(const f of require('fs').readdirSync('writing-tests').filter(f=>f.endsWith('.json')))m.normalizeWriting(require('fs').readFileSync('writing-tests/'+f,'utf8'));console.log('ok')})"`
Expected: `ok`; 21 dosya. Birkaç görseli Read ile göz kontrolü.

- [ ] **Step 4: Commit** (yalnız `.gitignore`)

### Task 3: Test içe aktarma ve listeler writing'i tanır

**Files:**
- Modify: `web/js/app.js` (`normalizeReading`, `showReadings`, `addReadingFiles`, `readingItemHtml` kullanımı)

**Interfaces:**
- Consumes: `normalizeWriting` (Task 1).
- Produces: `normalizeReading(raw, opts)` — `kind === 'writing'` ise `normalizeWriting(raw)` döner. `showReadings` listesi `kind` `reading` olmayanları göstermez. `addReadingFiles` writing dosyasını reddeder: "…bir Writing testi; Deneme sınavı sayfasından ekle". `openReading` writing satırı açılırsa `showMocks()`'a yönlenir.

- [ ] **Step 1:** `tests/mock-core.test.mjs`'e writing'in görsel eksik/yanlış biçim hatası testi ekle; çalıştır, FAIL gör (Task 1 zaten yakaladıysa atla ve ledger'a yaz).
- [ ] **Step 2:** app.js değişiklikleri.
- [ ] **Step 3: Verify:** `node --check web/js/app.js` → çıktı yok. `node --test tests/` → PASS.
- [ ] **Step 4: Commit**

### Task 4: Listening kancası

**Files:**
- Modify: `web/js/listening.js`

**Interfaces:**
- Produces:
  - `export function startListeningExam(fromPart: number): void` (mevcut `startExam`).
  - `finishExam` sonunda: `if (C.onExamDone) C.onExamDone(curTest()); else if (!C.reading.checked) C.checkReading();`
  - `renderBar` sınav kapısında `C.mockActive?.()` true ise "Pratik modu" düğmesi çizilmez.
- Consumes (ctx, app.js `initListening` çağrısına eklenir): `onExamDone(t)`, `mockActive()`.

- [ ] **Step 1:** Değişiklikler. **Step 2:** `node --check web/js/listening.js`. **Step 3: Commit**

### Task 5: `mock.js` akış, görünümler, kilitler

**Files:**
- Create: `web/js/mock.js`, `web/mock.css`
- Modify: `web/js/app.js` (init, `data-act` switch, keydown, Android back, `openReading` kancası, `renderSidebar` nav aktifliği, yeni `essayReportFor(id)`), `web/index.html` (nav düğmesi `#nav-mock`, `data-act="mocks"`, `mock.css` link)

**Interfaces:**
- Consumes: Task 1 tüm exportlar; listening.js `startListeningExam`, `examRunning`; app.js `store`, `state`, `main`, `reading`, `openReading`, `readingResult`, `analyzeEssay`, `toast`, `confirmBox`, `openModal`, `setTitle`, `leaveStudy`, `renderSidebar`, `showHome`, `normalizeReading`, `ICON`, `ic`, `essayReportFor`.
- Produces:
  - `initMock(ctx)`, `showMocks()`, `resumeMock(): boolean` (aktif deneme varsa ilgili bölümü açar, true döner), `mockActive(): boolean`, `mockActAllowed(act: string): boolean`, `onReadingOpen(t)` (openReading sonunda çağrılır: denemedeki testse sınav çubuğunu koyar, geri/kontrol/menü/sayaç düğmelerini gizler), `onListeningDone(t)`, `mockBack(): boolean` (Esc/Android: deneme sürerken true döner, hiçbir şey yapmaz).
  - app.js: `async function essayReportFor(id): Promise<report>` — mevcut rapor kodundan ayrılır (görsel okuma + `sync.aiEssayReport` + `store.saveEssayReport`); mevcut düğme akışı bunu çağırır.
  - Görünümler: `mocks`, `mock-writing`, `mock-result`. `body.mock-on` sınıfı kenar çubuğunu ve alt sekme çubuğunu gizler.
  - Oturum: `{ active: { key, ids: {listening, reading, writing}, stage, startedAt, readingEnd, writingEnd, essays: {task1, task2} }, history: [{ key, label, at, abandoned, L, R, W, T1, T2, overall, ids, essays }] }`.
- Akış: Başlat (onay: kurallar, ses klasörü `getRootHandle({prompt:true})` gerekli, önceki cevap varsa sıfırlanacağı) → L ve R testlerinin cevapları/sonuçları sıfırlanır → Listening testi açılır, `startListeningExam(0)` → `onListeningDone`: sonuç kaydedilir (işaret gösterilmez), `readingEnd = now+60dk`, Reading açılır → bitişte (süre ya da onaylı erken bitir) sonuç kaydedilir, iki essay oluşturulur (task1 görseli `setEssayImage`), `writingEnd = now+60dk`, `mock-writing` → bitişte metinler kaydedilir, `stage='scoring'`, `mock-result` iki raporu ister (sırayla), bandları hesaplar, `history`'ye yazar, `active` silinir.
  - Saniyelik denetim: `setInterval` + `visibilitychange`; bitiş geçmişse bölüm biter.

- [ ] **Step 1:** mock.js + mock.css + app.js/index.html kancaları.
- [ ] **Step 2: Verify:** `node --check` her JS dosyası → çıktı yok; `node --test tests/` → PASS.
- [ ] **Step 3: Commit**

### Task 6: Sürüm, tarayıcı doğrulaması

**Files:** Modify `web/sw.js`

- [ ] **Step 1:** `CACHE = 'kelime-v60'`, ASSETS'e üç dosya.
- [ ] **Step 2: Tarayıcı (preview `web`):** SW kaydını sil + `caches` temizle, yenile. Önizlemede bir set içe aktar (c17-t2 listening/reading + writing JSON, `_mock-test/` geçici klasörden, `.git/info/exclude`'da). Doğrula:
  - Set listesi `Cambridge 17 · Test 2` tamam görünür.
  - Başlat → Listening sınav çubuğu, kenar çubuğu gizli, Esc etkisiz. (Ses klasörü önizlemede bağlanamazsa: kapı kartı görünür ve pratik düğmesi yok — Review Focus 2.)
  - `localStorage` ile `stage:'reading'`, `readingEnd` geçmiş ayarla, yenile → Writing açılır (Review Focus 1).
  - Writing'de yaz, `writingEnd` geçmişe çek → sonuç sayfası; yapay zekâ çağrısı önizlemede giriş yoksa hata → "rapor bekliyor" + "Yeniden dene" (Review Focus 4).
  - "Denemeyi bırak" → geçmişte "yarıda bırakıldı".
  - Konsol hatasız.
- [ ] **Step 3:** Geçici dosyaları ve önizleme verisini temizle. Commit.

