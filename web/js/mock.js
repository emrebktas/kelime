import { ic, ICON } from './icons.js';
import { mockSets, writingBand, overallBand } from './mock-core.js';
import { startListeningExam } from './listening.js';
// IELTS deneme sınavı: Listening → Reading → Writing, katı sürelerle, tek oturumda.
// Listening ve Reading mevcut test sayfasında çözülür; bu modül üstüne deneme çubuğunu koyar ve gezinmeyi kilitler.
// Writing için kendi ekranını çizer; yazılar normal essay olarak kaydedilir, puanlama yapay zekâ raporuyla yapılır.
// Oturum yalnız bu cihazda: localStorage['kelime.mock']. Sayfa kapanırsa açılışta kaldığı yerden sürer.
// app.js ortak yardımcıları initMock(ctx) ile verir.

let C = null;
const KEY = 'kelime.mock';
const SECTION_MS = 60 * 60 * 1000; // Reading ve Writing: 60 dk (mutlak bitiş zamanı; sayfa kapalıyken de işler)
const MIN_WORDS = 30; // bunun altındaki yazı analiz edilmez, o task 0 alır
let S = { active: null, history: [] };
let tab = 'task1';
let saveTimer = null;
let scoring = false;

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtLeft = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const band = (b) => (b == null ? '–' : Number(b).toFixed(1));
// IELTS sayımı gibi: içinde harf ya da rakam olan her boşlukla ayrılmış parça bir kelime
const countWords = (s) => String(s || '').split(/\s+/).filter((t) => /[\p{L}\p{N}]/u.test(t)).length;
const SECTION = { listening: 'Listening', reading: 'Reading', writing: 'Writing' };

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || '{}');
    return { active: s.active || null, history: Array.isArray(s.history) ? s.history : [] };
  } catch { return { active: null, history: [] }; }
}
function save() {
  S.history = S.history.slice(-50);
  localStorage.setItem(KEY, JSON.stringify(S));
}

export function initMock(ctx) {
  C = ctx;
  S = load();
  setInterval(tick, 1000);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flushWriting(); else tick(); });
  addEventListener('pagehide', flushWriting);
}

/** Deneme sürüyor mu? Sürerken gezinme kilitli. */
export const mockActive = () => !!S.active;
/** Deneme sürerken yalnız deneme düğmeleri ve tema çalışır. */
export const mockActAllowed = (act) => !S.active || !!act && (act.startsWith('mock-') || act === 'theme');
/** Esc / Android geri: deneme sürerken hiçbir şey yapılmaz (true = olay yutuldu). */
export const mockBack = () => !!S.active;

/* ---- saniyelik denetim: süre dolduysa bölüm biter (sayfa kapalıyken dolmuşsa açılışta hemen) */

function tick() {
  const a = S.active;
  if (!a) return;
  const now = Date.now();
  if (a.stage === 'reading' && now >= a.readingEnd) { finishReading(); return; }
  if (a.stage === 'writing' && now >= a.writingEnd) { finishWriting(); return; }
  const el = $('#mk-time');
  const end = a.stage === 'reading' ? a.readingEnd : a.stage === 'writing' ? a.writingEnd : 0;
  if (el && end) {
    el.textContent = fmtLeft(end - now);
    el.classList.toggle('warn', end - now < 5 * 60 * 1000);
  }
}

/** Açılışta: süren deneme varsa ilgili bölümü açar, puanlaması yarım kalan son deneme varsa sonucunu gösterir. */
export function resumeMock() {
  const a = S.active;
  if (!a) {
    const i = S.history.length - 1;
    const h = S.history[i];
    if (h && h.status === 'scoring' && Date.now() - h.at < 24 * 3600 * 1000) { showMockResult(i); return true; }
    return false;
  }
  if (a.stage === 'listening') { C.reading.id = null; C.openReading(a.ids.listening); return true; }
  if (a.stage === 'reading') {
    if (Date.now() >= a.readingEnd) finishReading(); else { C.reading.id = null; C.openReading(a.ids.reading); }
    return true;
  }
  if (a.stage === 'writing') {
    if (Date.now() >= a.writingEnd) finishWriting(); else showMockWriting();
    return true;
  }
  S.active = null; // bilinmeyen aşama: oturumu bırak
  save();
  return false;
}

/* ---- liste sayfası */

function sets() {
  return mockSets(C.store.listReadings().map((t) => ({ id: t.id, title: t.title })));
}

export function showMocks() {
  const { state, main } = C;
  if (S.active) { resumeMock(); return; }
  C.leaveStudy();
  state.view = 'mocks';
  document.body.classList.remove('menu-open');
  C.renderSidebar();
  C.setTitle('Deneme sınavı');
  const list = sets();
  const ready = list.filter((s) => s.complete).length;
  const hist = S.history.map((h, i) => [h, i]).reverse();
  main.innerHTML = `
    <div class="page mk-page">
      <header class="deck-head">
        <button class="icon-btn head-btn" data-act="home" title="Ana sayfaya dön (Esc)" aria-label="Ana sayfaya dön">${ICON.home}</button>
        <div class="deck-title">
          <h1>Deneme sınavı</h1>
          <div class="sub">IELTS Academic · Listening → Reading → Writing · ${ready} hazır set</div>
        </div>
        <button data-act="mock-import">+ Writing testi ekle</button>
        <input type="file" accept=".json,application/json" multiple hidden id="mk-file">
      </header>
      <div class="panel mk-rules">
        <b>${ic('info')} Nasıl işler?</b>
        <ul>
          <li><b>Listening</b> (yaklaşık 30 dk): dört part bir kez, durdurmadan çalar; sonunda 2 dk gözden geçirme.</li>
          <li><b>Reading</b> 60 dk, <b>Writing</b> 60 dk (Task 1 + Task 2). Süre dolunca bölüm kendiliğinden biter.</li>
          <li>Deneme sürerken başka sayfaya geçilmez. Sayfa kapanırsa kaldığı yerden sürer; Reading ve Writing süresi bu sırada da işler.</li>
          <li>Sonuçta üç bölümün bandı ve genel band çıkar. Writing yapay zekâ raporuyla puanlanır (giriş gerekir).</li>
        </ul>
      </div>
      <h2 class="mk-h">Setler</h2>
      ${list.length ? `<div class="mk-sets">${list.map(setHtml).join('')}</div>`
        : '<div class="panel empty">Henüz set yok. Listening, Reading ve Writing testleri “Cambridge N · Listening/Reading/Writing Test k” başlığıyla eklenince burada birleşir.</div>'}
      ${hist.length ? `<h2 class="mk-h">Geçmiş</h2><div class="essay-list">${hist.map(([h, i]) => histHtml(h, i)).join('')}</div>` : ''}
    </div>`;
  $('#mk-file').addEventListener('change', async (e) => {
    const files = [...(e.target.files || [])];
    e.target.value = '';
    if (files.length) importWriting(await Promise.all(files.map((f) => f.text())));
  });
}

function setHtml(s) {
  const chip = (k) => `<span class="mk-chip ${s[k] ? 'ok' : 'miss'}">${s[k] ? ic('check') : ic('x')} ${SECTION[k]}</span>`;
  const missing = ['listening', 'reading', 'writing'].filter((k) => !s[k]).map((k) => SECTION[k]);
  return `<div class="mk-set panel">
    <b class="mk-set-title">${esc(s.label)}</b>
    <span class="mk-chips">${chip('listening')}${chip('reading')}${chip('writing')}</span>
    ${s.complete ? `<button class="primary" data-act="mock-start" data-key="${esc(s.key)}">${ic('play')} Başlat</button>`
      : `<span class="muted mk-miss">Eksik: ${esc(missing.join(', '))}</span>`}
  </div>`;
}

function histHtml(h, i) {
  const date = new Date(h.at).toLocaleDateString('tr-TR', { day: 'numeric', month: 'short', year: 'numeric' });
  const meta = h.abandoned ? '<span class="muted">yarıda bırakıldı</span>'
    : h.status === 'scoring' ? `<span class="muted">L ${band(h.L)} · R ${band(h.R)} · Writing puanlanmadı</span>`
      : `<span class="ei-ok">Genel ${band(h.overall)}</span><span class="muted">L ${band(h.L)} · R ${band(h.R)} · W ${band(h.W)}</span>`;
  return `<button class="essay-item" data-act="mock-result" data-i="${i}">
    <span class="ei-title">${esc(h.label)}</span>
    <span class="ei-meta">${meta}<span class="muted">${date}</span></span>
  </button>`;
}

/** Writing JSON dosyalarını ekler (aynı başlık varsa atlar). */
function importWriting(texts) {
  const { store } = C;
  const have = new Set(store.listReadings().map((t) => t.title));
  let added = 0;
  let skipped = 0;
  const errors = [];
  for (const text of texts) {
    let content;
    try { content = C.normalizeReading(text); } catch (e) {
      errors.push(e instanceof SyntaxError ? 'JSON okunamadı' : e.message);
      continue;
    }
    if (content.kind !== 'writing') { errors.push(`“${content.title}” bir Writing testi değil`); continue; }
    if (have.has(content.title)) { skipped++; continue; }
    try { store.createReading(content); } catch (e) { errors.push(`“${content.title}”: ${e.message}`); continue; }
    have.add(content.title);
    added++;
  }
  const msg = `${added} Writing testi eklendi${skipped ? `, ${skipped} test zaten vardı` : ''}.${errors.length ? ` Eklenemeyen: ${errors.join('; ')}` : ''}`;
  C.toast(msg, errors.length ? 'error' : 'success', errors.length ? 8000 : 4000);
  showMocks();
}

/* ---- başlatma ve bölüm geçişleri (her geçiş yalnız beklenen aşamadan bir kez çalışır) */

const hasAnswers = (t) => !!t && (!!t.result || Object.keys(t.answers || {}).length > 0);

async function startMock(key) {
  const { store } = C;
  const s = sets().find((x) => x.key === key);
  if (!s?.complete) return;
  const prior = hasAnswers(store.getReading(s.listening)) || hasAnswers(store.getReading(s.reading));
  const ok = await C.confirmBox(
    `Listening → Reading → Writing arka arkaya çözülecek (yaklaşık 2 saat 40 dk). Bölümler duraklatılamaz; süre dolunca bölüm kendiliğinden biter. `
    + 'Listening sesleri için Cambridge klasörü bağlı olmalı.'
    + (prior ? ' Bu setin Listening ve Reading testlerindeki önceki cevapların ve sonuçların sıfırlanacak.' : ''),
    { ok: 'Denemeyi başlat', title: s.label });
  if (!ok || S.active) return;
  for (const id of [s.listening, s.reading]) {
    store.saveReadingAnswers(id, {});
    store.saveReadingResult(id, null);
  }
  S.active = { key: s.key, label: s.label, ids: { listening: s.listening, reading: s.reading, writing: s.writing },
    stage: 'listening', startedAt: Date.now(), readingEnd: null, writingEnd: null, essays: null };
  save();
  C.reading.id = null; // önceki kontrol durumu (işaretler) taşınmasın
  C.openReading(s.listening);
  startListeningExam(0); // onaydan hemen sonra: tarayıcı sesi ve klasör iznini kullanıcı eylemine bağlar
}

/** Listening sınavı (gözden geçirme dahil) bitti: sonucu kaydet, Reading'i başlat. true = deneme üstlendi. */
export function onListeningDone(t) {
  const a = S.active;
  if (!a || a.stage !== 'listening' || t?.id !== a.ids.listening) return false;
  a.stage = 'reading';
  a.readingEnd = Date.now() + SECTION_MS;
  save();
  const answers = C.reading.id === t.id ? { ...C.reading.answers } : { ...(t.answers || {}) };
  C.store.saveReadingAnswers(t.id, answers);
  C.store.saveReadingResult(t.id, C.readingResult(t.content, answers));
  C.reading.id = null;
  C.openReading(a.ids.reading);
  return true;
}

function finishReading() {
  const a = S.active;
  if (!a || a.stage !== 'reading') return;
  const { store } = C;
  C.flushReading();
  a.stage = 'writing';
  a.writingEnd = Date.now() + SECTION_MS;
  save();
  const t = store.getReading(a.ids.reading);
  if (t) {
    const answers = C.reading.id === t.id ? { ...C.reading.answers } : { ...(t.answers || {}) };
    store.saveReadingAnswers(t.id, answers);
    store.saveReadingResult(t.id, C.readingResult(t.content, answers));
  }
  const w = store.getReading(a.ids.writing)?.content;
  const e1 = store.createEssay('task1');
  const e2 = store.createEssay('task2');
  a.essays = { task1: e1.id, task2: e2.id };
  save();
  store.saveEssay(e1.id, { title: `Deneme · ${a.label} · Task 1`, prompt: w?.task1?.prompt || '', body: '' });
  store.saveEssay(e2.id, { title: `Deneme · ${a.label} · Task 2`, prompt: w?.task2?.prompt || '', body: '' });
  try { if (w?.task1?.image) store.setEssayImage(e1.id, w.task1.image); } catch (e) { console.warn('Task 1 görseli kaydedilemedi', e); }
  C.reading.id = null;
  tab = 'task1';
  showMockWriting();
}

function finishWriting() {
  const a = S.active;
  if (!a || a.stage !== 'writing') return;
  flushWriting();
  const { store, state } = C;
  const L = store.getReading(a.ids.listening)?.result;
  const R = store.getReading(a.ids.reading)?.result;
  S.history.push({ key: a.key, label: a.label, at: Date.now(), ids: a.ids, essays: a.essays,
    L: L?.band ?? null, R: R?.band ?? null, Lscore: L ? `${L.score}/${L.total}` : '', Rscore: R ? `${R.score}/${R.total}` : '',
    T1: null, T2: null, W: null, overall: null, short: [], status: 'scoring', error: '' });
  S.active = null;
  save();
  state.flushEssay = null;
  C.reading.id = null;
  showMockResult(S.history.length - 1);
}

async function abandonMock() {
  const a = S.active;
  if (!a) return;
  if (!await C.confirmBox('Deneme yarıda bırakılacak ve puanlanmayacak. Bu bölümde yazdıkların kayıtlı kalır.', { ok: 'Denemeyi bırak', danger: true, title: 'Denemeyi bırak?' })) return;
  if (S.active !== a) return;
  C.flushReading();
  flushWriting();
  S.history.push({ key: a.key, label: a.label, at: Date.now(), ids: a.ids, essays: a.essays, abandoned: true, stage: a.stage });
  S.active = null;
  save();
  C.state.flushEssay = null;
  C.reading.id = null;
  showMocks();
}

async function finishEarly() {
  const a = S.active;
  if (!a || (a.stage !== 'reading' && a.stage !== 'writing')) return;
  const end = a.stage === 'reading' ? a.readingEnd : a.writingEnd;
  const msg = a.stage === 'reading'
    ? `Reading bölümü şimdi bitsin mi? Kalan süre ${fmtLeft(end - Date.now())}. Cevapların kaydedilir ve Writing başlar.`
    : `Writing bölümü şimdi bitsin mi? Kalan süre ${fmtLeft(end - Date.now())}. Yazıların puanlamaya gönderilir.`;
  if (!await C.confirmBox(msg, { ok: 'Bölümü bitir', title: `${SECTION[a.stage]} bitsin mi?` })) return;
  if (a.stage === 'reading') finishReading(); else finishWriting();
}

/* ---- Listening / Reading sayfasında deneme çubuğu */

/** openReading sonunda çağrılır: denemedeki testse test kontrollerini gizler, deneme çubuğunu ekler. */
export function onReadingOpen(t) {
  const a = S.active;
  if (!a) return;
  const sec = t.id === a.ids.listening ? 'listening' : t.id === a.ids.reading ? 'reading' : null;
  if (!sec) return;
  $('.rd-page')?.classList.add('mk-exam');
  $('.rd-bar')?.insertAdjacentHTML('beforeend', `
    <span class="mk-inbar">
      <span class="badge">Deneme · ${SECTION[sec]}</span>
      ${sec === 'reading' ? `<b class="mk-time" id="mk-time" title="Kalan süre"></b>
        <button type="button" class="primary" data-act="mock-finish">${ic('check')} Bölümü bitir</button>` : ''}
      <button type="button" class="ghost" data-act="mock-abandon" title="Denemeyi bırak">${ic('x')}<span class="mk-hide-sm"> Bırak</span></button>
    </span>`);
  tick();
}

/* ---- Writing ekranı */

function showMockWriting() {
  const a = S.active;
  if (!a || a.stage !== 'writing') return;
  const { store, state, main } = C;
  C.leaveStudy();
  state.view = 'mock-writing';
  document.body.classList.remove('menu-open');
  C.renderSidebar();
  C.setTitle(`${a.label} · Writing`);
  const w = store.getReading(a.ids.writing)?.content;
  const task = (k) => {
    const e = store.getEssay(a.essays?.[k]);
    const img = k === 'task1' ? (store.getEssayImage(e?.id) || w?.task1?.image || '') : '';
    const prompt = e?.prompt || w?.[k]?.prompt || '';
    return `<section class="mk-task" data-task="${k}" ${k === tab ? '' : 'hidden'}>
      <div class="mk-prompt panel" lang="en">
        <div class="mk-prompt-text">${esc(prompt) || '<span class="muted">Soru bulunamadı.</span>'}</div>
        ${img ? `<img src="${esc(img)}" alt="Task 1 görseli">` : ''}
      </div>
      <div class="mk-editor">
        <textarea id="mk-body-${k}" data-task="${k}" lang="en" spellcheck="false" autocomplete="off" placeholder="${k === 'task1' ? 'Task 1 raporunu' : 'Task 2 yazını'} buraya yaz…">${esc(e?.body || '')}</textarea>
        <div class="mk-count muted" id="mk-count-${k}"></div>
      </div>
    </section>`;
  };
  main.innerHTML = `
    <div class="mk-write">
      <header class="rd-bar mk-wbar">
        <span class="badge">Deneme · Writing</span>
        <b class="rd-title">${esc(a.label)}</b>
        <div class="seg rd-parts mk-tabs" role="tablist">
          <button type="button" role="tab" data-act="mock-tab" data-tab="task1">Task 1 <small id="mk-tc-task1"></small></button>
          <button type="button" role="tab" data-act="mock-tab" data-tab="task2">Task 2 <small id="mk-tc-task2"></small></button>
        </div>
        <span class="spacer"></span>
        <b class="mk-time" id="mk-time" title="Kalan süre"></b>
        <button type="button" class="primary" data-act="mock-finish">${ic('check')} Bölümü bitir</button>
        <button type="button" class="ghost" data-act="mock-abandon" title="Denemeyi bırak">${ic('x')}<span class="mk-hide-sm"> Bırak</span></button>
      </header>
      <div class="mk-tasks">${task('task1')}${task('task2')}</div>
    </div>`;
  for (const ta of $$('.mk-editor textarea', main)) {
    ta.addEventListener('input', () => {
      renderCounts();
      clearTimeout(saveTimer);
      saveTimer = setTimeout(flushWriting, 600);
    });
  }
  state.flushEssay = flushWriting; // başka yere geçerken / arka plana alınırken kaydedilir
  renderTabs();
  renderCounts();
  tick();
}

function renderTabs() {
  for (const b of $$('.mk-tabs [data-tab]')) b.classList.toggle('on', b.dataset.tab === tab);
  for (const s of $$('.mk-task')) s.hidden = s.dataset.task !== tab;
}

function renderCounts() {
  for (const k of ['task1', 'task2']) {
    const ta = $(`#mk-body-${k}`);
    if (!ta) continue;
    const n = countWords(ta.value);
    const min = k === 'task1' ? 150 : 250;
    const c = $(`#mk-count-${k}`);
    if (c) { c.textContent = `${n} kelime · en az ${min}`; c.classList.toggle('low', n < min); }
    const tc = $(`#mk-tc-${k}`);
    if (tc) tc.textContent = `· ${n}`;
  }
}

/** Ekrandaki Writing metinlerini essay kayıtlarına yazar. */
function flushWriting() {
  clearTimeout(saveTimer);
  saveTimer = null;
  const a = S.active;
  if (!a?.essays) return;
  for (const k of ['task1', 'task2']) {
    const ta = $(`#mk-body-${k}`);
    const id = a.essays[k];
    const e = id && C.store.getEssay(id);
    if (!ta || !e || e.body === ta.value) continue;
    C.store.saveEssay(id, { body: ta.value, words: countWords(ta.value) });
  }
}

/* ---- sonuç sayfası ve puanlama */

function showMockResult(i) {
  const h = S.history[i];
  if (!h) { showMocks(); return; }
  const { state, main, store } = C;
  C.leaveStudy();
  state.view = 'mock-result';
  state.mockIdx = i;
  document.body.classList.remove('menu-open');
  C.renderSidebar();
  C.setTitle(`${h.label} · Sonuç`);
  const date = new Date(h.at).toLocaleString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const essay = (k) => store.getEssay(h.essays?.[k]);
  const card = (name, b, sub, links) => `<div class="mk-card panel"><span class="muted">${name}</span><b class="mk-band">${band(b)}</b>
    <span class="muted mk-sub">${sub}</span><div class="mk-links">${links}</div></div>`;
  const rLink = (id, label) => (id && store.getReading(id) ? `<button class="link-btn" data-reading="${id}">${label}</button>` : '');
  const eLink = (k, label) => (essay(k) ? `<button class="link-btn" data-essay="${essay(k).id}">${label}</button>` : '');
  const tBand = (f, k) => `${k === 'task1' ? 'Task 1' : 'Task 2'} ${band(h[f])}${(h.short || []).includes(k) ? ' (yazılmadı / çok kısa)' : ''}`;
  let status = '';
  if (h.abandoned) status = `<div class="panel mk-status">${ic('alert')} Bu deneme ${esc(SECTION[h.stage] || '')} bölümünde yarıda bırakıldı; puanlanmadı.</div>`;
  else if (h.status === 'scoring') {
    status = scoring
      ? `<div class="panel mk-status">${ic('grad')} Writing puanlanıyor… İki yazı sırayla analiz edilir; bu birkaç dakika sürebilir.</div>`
      : `<div class="panel mk-status warn">${ic('alert')} Writing raporu bekliyor${h.error ? `: ${esc(h.error)}` : '.'}
          <button class="primary" data-act="mock-score" data-i="${i}">${ic('refresh')} Yeniden dene</button></div>`;
  }
  main.innerHTML = `
    <div class="page mk-page">
      <header class="deck-head">
        <button class="icon-btn head-btn" data-act="mocks" title="Denemelere dön (Esc)" aria-label="Denemelere dön">${ICON.back.replace(/width="16" height="16"[^>]*/, '')}</button>
        <div class="deck-title">
          <h1>${esc(h.label)}</h1>
          <div class="sub">${date}</div>
        </div>
      </header>
      ${status}
      ${h.abandoned ? '' : `<div class="mk-overall panel"><span class="muted">Genel band</span><b>${band(h.overall)}</b></div>`}
      <div class="mk-cards">
        ${card('Listening', h.L, h.Lscore ? `${h.Lscore} doğru` : '', rLink(h.ids?.listening, 'Cevapları incele'))}
        ${card('Reading', h.R, h.Rscore ? `${h.Rscore} doğru` : '', rLink(h.ids?.reading, 'Cevapları incele'))}
        ${card('Writing', h.W, h.abandoned ? '' : `${tBand('T1', 'task1')} · ${tBand('T2', 'task2')}`, `${eLink('task1', 'Task 1 raporu')}${eLink('task2', 'Task 2 raporu')}`)}
      </div>
      <p class="muted mk-note">Writing bandı = (Task 1 + 2 × Task 2) / 3; genel band üç bölümün ortalaması (IELTS yuvarlaması). Speaking dahil değil.</p>
    </div>`;
  if (h.status === 'scoring' && !scoring && !h.error) scoreEntry(i);
}

async function scoreEntry(i) {
  const h = S.history[i];
  if (!h || h.status !== 'scoring' || scoring) return;
  scoring = true;
  h.error = '';
  h.short ||= [];
  if (C.state.view === 'mock-result' && C.state.mockIdx === i) showMockResult(i);
  try {
    for (const [k, f] of [['task1', 'T1'], ['task2', 'T2']]) {
      if (h[f] != null) continue;
      const e = C.store.getEssay(h.essays?.[k]);
      if (!e || countWords(e.body) < MIN_WORDS) {
        h[f] = 0; // yazılmamış ya da çok kısa yazı analiz edilmez
        if (!h.short.includes(k)) h.short.push(k);
      } else if (e.report?.overall != null) {
        h[f] = e.report.overall;
      } else {
        const rep = await C.essayReportFor(e.id);
        h[f] = rep.overall;
      }
      save();
    }
    h.W = writingBand(h.T1, h.T2);
    h.overall = overallBand([h.L, h.R, h.W]);
    h.status = 'done';
  } catch (err) {
    h.error = err.message || String(err);
  } finally {
    scoring = false;
    save();
    if (C.state.view === 'mock-result' && C.state.mockIdx === i) showMockResult(i);
  }
}

/* ---- düğmeler (app.js tıklama yöneticisi "mock-" ile başlayan eylemleri buraya verir) */

export async function mockAct(act, el) {
  switch (act) {
    case 'mock-import': $('#mk-file')?.click(); break;
    case 'mock-start': await startMock(el.dataset.key); break;
    case 'mock-finish': await finishEarly(); break;
    case 'mock-abandon': await abandonMock(); break;
    case 'mock-tab': flushWriting(); tab = el.dataset.tab === 'task2' ? 'task2' : 'task1'; renderTabs(); $(`#mk-body-${tab}`)?.focus(); break;
    case 'mock-result': showMockResult(Number(el.dataset.i)); break;
    case 'mock-score': await scoreEntry(Number(el.dataset.i)); break;
    default: break;
  }
}

/** Esc / Android geri, deneme dışında: sonuçtan listeye, listeden ana sayfaya. */
export function mockNavBack() {
  if (C.state.view === 'mock-result') { showMocks(); return true; }
  if (C.state.view === 'mocks') { C.showHome(); return true; }
  return false;
}
