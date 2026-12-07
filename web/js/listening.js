import { ic, ICON } from './icons.js';
// IELTS Listening bölümü: test listesi, toplu içe aktarma, Cambridge ses klasörü ve ses çubuğu (pratik / sınav modu).
// Testler Okuma ile aynı biçimde (kelime-reading, kind: 'listening') kullanıcının hesabındaki reading_tests tablosunda durur.
// Sesler hiçbir yere yüklenmez: kullanıcının bağladığı Cambridge klasöründen, bu bilgisayarda çalınır.
// app.js ortak yardımcıları initListening(ctx) ile verir.

let C = null;

export function initListening(ctx) { C = ctx; }

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const isListening = (t) => t?.content?.kind === 'listening';

/* ---- liste */

export function showListenings() {
  const { store, state, main } = C;
  C.leaveStudy();
  state.view = 'listenings';
  document.body.classList.remove('menu-open');
  C.renderSidebar();
  C.setTitle('Listening');
  const tests = store.listReadings().filter(isListening);
  main.innerHTML = `
    <div class="page">
      <header class="deck-head">
        <button class="icon-btn head-btn" data-act="home" title="Ana sayfaya dön (Esc)" aria-label="Ana sayfaya dön">${ICON.home}</button>
        <div class="deck-title">
          <h1>Listening</h1>
          <div class="sub">IELTS Listening · ${tests.length} test</div>
        </div>
        <button class="primary" data-act="listening-import">+ Test ekle</button>
        <input type="file" accept=".json,application/json" multiple hidden id="ls-file">
      </header>
      <div id="ls-folder"></div>
      ${tests.length ? `<div class="essay-list">${tests.map(C.readingItemHtml).join('')}</div>`
        : `<div class="panel empty">Henüz listening testi yok. “+ Test ekle” ile hazırlanan test dosyalarını (JSON) seçebilirsin; birden fazla dosyayı aynı anda seçmek mümkün.</div>`}
    </div>`;
  $('#ls-file').addEventListener('change', async (e) => {
    const files = [...(e.target.files || [])];
    e.target.value = '';
    if (files.length) importListeningFiles(await Promise.all(files.map((f) => f.text())));
  });
  renderFolder();
}

/** Seçilen JSON dosyalarını ekler; aynı başlıklı test zaten varsa atlar. */
export function importListeningFiles(texts) {
  const { store } = C;
  const have = new Set(store.listReadings().map((t) => t.title));
  let added = 0;
  let skipped = 0;
  const errors = [];
  for (const text of texts) {
    let content;
    try { content = C.normalizeReading(text, { lenient: true }); } catch (e) {
      errors.push(e instanceof SyntaxError ? 'JSON okunamadı' : e.message);
      continue;
    }
    if (content.kind !== 'listening') { errors.push(`“${content.title}” bir listening testi değil`); continue; }
    if (have.has(content.title)) { skipped++; continue; }
    store.createReading(content);
    have.add(content.title);
    added++;
  }
  const msg = `${added} test eklendi${skipped ? `, ${skipped} test zaten vardı` : ''}.${errors.length ? ` Eklenemeyen: ${errors.join('; ')}` : ''}`;
  C.toast(msg, errors.length ? 'error' : 'success', errors.length ? 8000 : 4000);
  showListenings();
}

/* ---- Cambridge ses klasörü: tutamaç yalnızca bu tarayıcıda (IndexedDB) saklanır, dosyalar kopyalanmaz */

let dbp = null;
function db() {
  dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open('kelime-listening', 1);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('handles')) r.result.createObjectStore('handles'); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function idb(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction('handles', mode);
    const q = fn(t.objectStore('handles'));
    t.oncomplete = () => res(q?.result);
    t.onerror = () => rej(t.error);
  });
}
const canPick = () => typeof window.showDirectoryPicker === 'function';

/** Kayıtlı klasör tutamacı. prompt: true iken (kullanıcı tıklamasıyla) okuma izni istenir. İzin yoksa null. */
export async function getRootHandle({ prompt = false } = {}) {
  const h = await idb('readonly', (s) => s.get('root')).catch(() => null);
  if (!h) return null;
  let p = await h.queryPermission({ mode: 'read' });
  if (p === 'prompt' && prompt) p = await h.requestPermission({ mode: 'read' }).catch(() => 'denied');
  return p === 'granted' ? h : null;
}
const storedRoot = () => idb('readonly', (s) => s.get('root')).catch(() => null);

export async function pickRoot() {
  if (!canPick()) { C.toast('Bu tarayıcı klasör erişimini desteklemiyor; Chrome ya da Edge kullan.', 'error', 6000); return null; }
  let h;
  try { h = await window.showDirectoryPicker({ id: 'kelime-cambridge', mode: 'read' }); } catch { return null; } // vazgeçildi
  await idb('readwrite', (s) => s.put(h, 'root'));
  C.toast(`“${h.name}” klasörü bağlandı.`, 'success');
  return h;
}

/** Cambridge klasörüne göre göreli yoldaki ses dosyası için geçici adres (çağıran işi bitince serbest bırakır). */
export async function audioUrl(relPath, root) {
  root ||= await getRootHandle();
  if (!root) throw Object.assign(new Error('Cambridge klasörü bağlı değil ya da erişim izni yok.'), { code: 'noroot' });
  const parts = String(relPath).split('/').filter(Boolean);
  // Kullanıcı Cambridge yerine bir üst/alt klasörü seçtiyse: yolun ilk parçaları klasör adıyla eşleşirse atlanır
  const at = parts.indexOf(root.name);
  let dir = root;
  const rest = at >= 0 ? parts.slice(at + 1) : parts;
  try {
    for (const name of rest.slice(0, -1)) dir = await dir.getDirectoryHandle(name);
    const file = await (await dir.getFileHandle(rest[rest.length - 1])).getFile();
    return URL.createObjectURL(file);
  } catch {
    throw Object.assign(new Error(`Ses dosyası bulunamadı: ${relPath}`), { code: 'nofile' });
  }
}

async function renderFolder() {
  const box = $('#ls-folder');
  if (!box) return;
  const h = await storedRoot();
  if (!box.isConnected) return;
  box.innerHTML = !canPick()
    ? `<div class="panel ls-folder">${ic('alert')} Sesler için klasör erişimi gerekiyor; bu tarayıcı desteklemiyor. Chrome ya da Edge kullan.</div>`
    : h ? `<div class="panel ls-folder">${ic('headphones')} <span>Ses klasörü: <b>${esc(h.name)}</b></span><button type="button" data-ls="pick">Değiştir</button></div>`
      : `<div class="panel ls-folder">${ic('headphones')} <span>Sesler bilgisayarındaki Cambridge klasöründen çalınır; hiçbir yere yüklenmez.</span><button type="button" class="primary" data-ls="pick">Cambridge klasörünü bağla</button></div>`;
  box.onclick = async (e) => { if (e.target.closest('[data-ls="pick"]') && await pickRoot()) renderFolder(); };
}

/* ---- test sayfasındaki ses çubuğu: başlangıç kartı, pratik ve sınav modu */

let curUrl = null; // çalan sesin geçici adresi
let loadTok = 0;
const REVIEW_SEC = 120; // sınavda son part bittikten sonraki gözden geçirme süresi
const L = { id: null, part: -1, audio: null, error: null, loading: false, exam: false, review: 0, reviewTimer: null };
const fmt = (s) => (Number.isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '–:––');
const curTest = () => C.store.getReading(L.id);
const modeOf = () => C.reading.answers?._mode || null;

function audioEl() {
  if (L.audio) return L.audio;
  const a = new Audio();
  a.preload = 'auto';
  a.addEventListener('timeupdate', renderTime);
  a.addEventListener('loadedmetadata', renderTime);
  a.addEventListener('play', renderBar);
  a.addEventListener('pause', renderBar);
  a.addEventListener('ended', onEnded);
  L.audio = a;
  return a;
}

/** Cevaplarla birlikte saklanan alanlar (_mode, _examPart); puanlamada yok sayılır. */
function saveMeta(fields) {
  Object.assign(C.reading.answers, fields);
  for (const [k, v] of Object.entries(fields)) if (v === undefined) delete C.reading.answers[k];
  C.store.saveReadingAnswers(L.id, { ...C.reading.answers });
}

/** openReading listening testi açınca çağırır. */
export function onOpen(t) {
  if (L.id !== t.id || !modeOf()) { stopAudio(); Object.assign(L, { id: t.id, part: -1, error: null }); }
  L.id = t.id;
  renderBar();
  if (modeOf() === 'practice' || t.result) onPart(C.reading.part);
}

/** Part sekmesi değişti: pratik modunda o part'ın sesi yüklenir (çalmaya başlamaz). Sınavda ses kendi sırasıyla ilerler. */
export function onPart(i) {
  const t = curTest();
  if (!t || i === L.part || L.exam || (modeOf() !== 'practice' && !t.result)) return;
  loadPart(t, i, { play: false });
}

async function loadPart(t, i, { play = false, prompt = false } = {}) {
  const a = audioEl();
  const tok = ++loadTok; // part'lar hızlı değiştirilirse eski yükleme yeni sesin üstüne yazmasın
  L.part = i;
  L.error = null;
  L.loading = true;
  renderBar();
  try {
    const root = await getRootHandle({ prompt });
    if (!root) throw Object.assign(new Error('Cambridge klasörü bağlı değil ya da erişim izni yok.'), { code: (await storedRoot()) ? 'perm' : 'noroot' });
    const url = await audioUrl(t.content.parts[i].audio, root);
    if (tok !== loadTok) { URL.revokeObjectURL(url); return; }
    if (curUrl) URL.revokeObjectURL(curUrl);
    curUrl = url;
    a.src = url;
    if (play) await a.play();
  } catch (e) {
    if (tok !== loadTok) return;
    a.removeAttribute('src');
    L.error = e;
    if (L.exam) { L.exam = false; } // sınav duraklar; devam kartından sürdürülebilir
  }
  L.loading = false;
  renderBar();
}

function stopAudio() {
  loadTok++; // süren yükleme sonradan ses başlatmasın
  L.loading = false;
  clearInterval(L.reviewTimer);
  L.reviewTimer = null;
  L.review = 0;
  L.exam = false;
  if (!L.audio) return;
  L.audio.pause();
  L.audio.removeAttribute('src');
  L.audio.load();
}

/** Liste ya da başka sayfaya geçince ses durur (sınav yarıda kalır; devam kartından sürdürülür). */
export function leaveListening() {
  if (C?.state.view === 'reading') return;
  stopAudio();
  L.id = null;
  L.part = -1;
}

/* ---- sınav akışı */

/** Deneme sınavı Listening bölümünü buradan başlatır (sınav modu, ilk part'tan ya da yarıda kalan part'tan). */
export function startListeningExam(fromPart) { startExam(fromPart); }

function startExam(fromPart) {
  const t = curTest();
  if (!t) return;
  stopAudio();
  L.exam = true;
  saveMeta({ _mode: 'exam', _examPart: fromPart });
  C.reading.part = fromPart;
  C.showReadingPart();
  loadPart(t, fromPart, { play: true, prompt: true });
}

function onEnded() {
  const t = curTest();
  if (!L.exam || !t) { renderBar(); return; }
  const next = L.part + 1;
  if (next < t.content.parts.length) {
    saveMeta({ _examPart: next });
    C.reading.part = next;
    C.showReadingPart();
    loadPart(t, next, { play: true });
    return;
  }
  // son part bitti: gözden geçirme süresi, sonra otomatik kontrol
  L.exam = false;
  L.review = REVIEW_SEC;
  L.reviewTimer = setInterval(() => {
    L.review--;
    if (L.review <= 0) { clearInterval(L.reviewTimer); L.reviewTimer = null; finishExam(); } else renderBar();
  }, 1000);
  renderBar();
}

function finishExam() {
  stopAudio();
  saveMeta({ _examPart: undefined });
  // deneme sınavındaysa sonucu deneme akışı kaydeder ve sonraki bölüme geçer
  if (C.onExamDone?.(curTest())) return;
  if (!C.reading.checked) C.checkReading();
  renderBar();
}

/** Sınav sürüyor mu (ses çalıyor ya da gözden geçirme süresi işliyor)? */
export const examRunning = () => L.exam || L.reviewTimer !== null;

/** "Kontrol et"e basılınca: sınav sürüyorsa onay ister ve sınavı bitirir. false dönerse kontrol yapılmaz. */
export async function beforeCheck() {
  if (!examRunning()) return true;
  if (!await C.confirmBox('Sınav bitirilip cevapların kontrol edilecek. Kalan ses çalınmayacak.', { ok: 'Sınavı bitir' })) return false;
  stopAudio();
  saveMeta({ _examPart: undefined });
  setTimeout(renderBar, 0); // kontrol (sonuç kaydı) bittikten sonra çubuk pratik görünümüne geçer
  return true;
}

/* ---- çizim */

function renderBar() {
  const bar = $('#ls-bar');
  const t = curTest();
  if (!bar || !t) return;
  const mode = modeOf();
  const gate = !t.result && (!mode || (mode === 'exam' && !L.exam && !L.reviewTimer));
  $('.rd-page')?.classList.toggle('ls-gate', gate);
  C.renderReadingBar();
  if (gate) {
    const resume = mode === 'exam' ? Number(C.reading.answers._examPart) || 0 : -1;
    bar.innerHTML = resume >= 0
      ? `<div class="ls-start panel">
          <h2>${ic('headphones')} Sınav yarıda kaldı</h2>
          <p class="muted">Cevapların kayıtlı. Sınav ${esc(t.content.parts[resume]?.title || '')} başından devam eder; ses yine durdurulamaz.</p>
          ${L.error ? `<p class="ls-err">${ic('alert')} ${esc(L.error.code === 'perm' ? 'Ses klasörüne erişim izni gerekiyor; devam edince izin istenecek.' : L.error.message)}</p>` : ''}
          <div class="ls-start-btns">
            <button type="button" class="primary" data-ls="resume" data-part="${resume}">${ic('play')} ${esc(t.content.parts[resume]?.title || '')} başından devam et</button>
            ${L.error?.code === 'noroot' || L.error?.code === 'nofile' ? '<button type="button" data-ls="pick">Klasörü bağla</button>' : ''}
          </div>
        </div>`
      : `<div class="ls-start panel">
          <h2>${ic('headphones')} Nasıl çözmek istersin?</h2>
          <div class="ls-modes">
            <button type="button" data-ls="exam"><b>Sınav modu</b><span>Dört part bir kez, durdurmadan çalar. Sonunda 2 dakika gözden geçirme süresi var.</span></button>
            ${C.mockActive?.() ? '' : `<button type="button" data-ls="practice"><b>Pratik modu</b><span>Sesi durdurup geri sarabilir, part'lar arasında gezebilirsin.</span></button>`}
          </div>
          <p class="muted">Her iki modda da transkript, cevaplar kontrol edildikten sonra açılır.</p>
        </div>`;
    return;
  }
  if (L.error) {
    const perm = L.error.code === 'perm';
    bar.innerHTML = `<div class="ls-warn">${ic('alert')} <span>${esc(perm ? 'Ses klasörüne erişim için izin gerekiyor.' : L.error.message)}</span>
      <button type="button" class="primary" data-ls="${perm ? 'grant' : 'pick'}">${perm ? 'İzin ver' : 'Klasörü bağla'}</button></div>`;
    return;
  }
  const a = audioEl();
  const partTitle = t.content.parts[L.part]?.title || '';
  if (L.reviewTimer) {
    bar.innerHTML = `<div class="ls-ctrl"><span class="badge">Sınav modu</span><b class="ls-part">Gözden geçirme</b>
      <span class="muted">Ses bitti. Cevaplarını gözden geçir; süre dolunca kontrol edilecek.</span><span class="spacer"></span><b class="ls-time">${fmt(L.review)}</b></div>`;
    return;
  }
  if (L.exam) {
    bar.innerHTML = `<div class="ls-ctrl"><span class="badge">Sınav modu</span><b class="ls-part">${L.loading ? 'Yükleniyor…' : `${ic('headphones')} ${esc(partTitle)} çalıyor`}</b>
      <div class="ls-prog"><i></i></div><span class="ls-time muted"></span></div>`;
    renderTime();
    return;
  }
  bar.innerHTML = `<div class="ls-ctrl">
      <button type="button" class="icon-btn" data-ls="back" title="5 sn geri" aria-label="5 saniye geri">−5</button>
      <button type="button" class="primary ls-play" data-ls="toggle" title="Oynat / durdur (Boşluk)" ${L.loading ? 'disabled' : ''}>${a.paused ? `${ic('play')} Oynat` : `${ic('pause')} Durdur`}</button>
      <button type="button" class="icon-btn" data-ls="fwd" title="5 sn ileri" aria-label="5 saniye ileri">+5</button>
      <b class="ls-part">${esc(partTitle)}</b>
      <input type="range" class="ls-seek" min="0" max="1000" value="0" aria-label="Konum">
      <span class="ls-time muted"></span>
    </div>`;
  renderTime();
}

function renderTime() {
  const a = L.audio;
  const time = $('#ls-bar .ls-time');
  if (!a || !time || L.reviewTimer) return;
  time.textContent = `${fmt(a.currentTime)} / ${fmt(a.duration)}`;
  const seek = $('#ls-bar .ls-seek');
  if (seek && document.activeElement !== seek && a.duration) seek.value = String(Math.round((a.currentTime / a.duration) * 1000));
  const prog = $('#ls-bar .ls-prog i');
  if (prog && a.duration) prog.style.width = `${(a.currentTime / a.duration) * 100}%`;
}

function toggle() {
  if (L.exam || L.reviewTimer) return; // sınavda ses durdurulamaz
  const a = audioEl();
  const t = curTest();
  if (!a.src) { if (t) loadPart(t, L.part < 0 ? C.reading.part : L.part, { play: true, prompt: true }); return; }
  if (a.paused) a.play().catch((e) => { L.error = e; renderBar(); }); else a.pause();
}

/** Test sayfasındaki çubuk tıklamaları (openReading bağlar). */
export function onBarClick(e) {
  const btn = e.target.closest('[data-ls]');
  const act = btn?.dataset.ls;
  if (!act) return;
  const t = curTest();
  if (!t) return;
  if (act === 'exam') { startExam(0); return; }
  if (act === 'resume') { startExam(Number(btn.dataset.part) || 0); return; }
  if (act === 'practice') {
    if (C.mockActive?.()) return; // denemede pratik modu yok
    saveMeta({ _mode: 'practice' }); renderBar(); loadPart(t, C.reading.part, { prompt: true }); return; }
  if (act === 'pick') { pickRoot().then((h) => { if (h && modeOf() !== 'exam') loadPart(t, Math.max(0, L.part)); else { L.error = null; renderBar(); } }); return; }
  if (L.exam || L.reviewTimer) return;
  const a = audioEl();
  if (act === 'toggle') toggle();
  else if (act === 'back') a.currentTime = Math.max(0, a.currentTime - 5);
  else if (act === 'fwd') a.currentTime = Math.min(a.duration || 0, a.currentTime + 5);
  else if (act === 'grant') loadPart(t, Math.max(0, L.part), { prompt: true });
}
export function onBarInput(e) {
  const a = L.audio;
  if (L.exam) return;
  if (e.target.classList.contains('ls-seek') && a?.duration) a.currentTime = (Number(e.target.value) / 1000) * a.duration;
}

/** Test sayfasında klavye: pratik modunda Boşluk oynat/durdur (yazı alanında değilken). İşlendiyse true. */
export function listeningKey(e, typing) {
  if (typing || e.key !== ' ' || !isListening(curTest())) return false;
  if (e.target.closest?.('button, input[type=range]')) return false; // düğmede Boşluk zaten tıklar
  e.preventDefault();
  toggle();
  return true;
}

const $ = (sel, root = document) => root.querySelector(sel);
