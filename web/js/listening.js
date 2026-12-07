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

let curUrl = null;
/** Cambridge klasörüne göre göreli yoldaki ses dosyası için geçici adres. */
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
    if (curUrl) URL.revokeObjectURL(curUrl);
    curUrl = URL.createObjectURL(file);
    return curUrl;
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

/* ---- test sayfasındaki ses çubuğu */

const L = { id: null, part: -1, audio: null, error: null, loading: false };
const fmt = (s) => (Number.isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '–:––');

function audioEl() {
  if (L.audio) return L.audio;
  const a = new Audio();
  a.preload = 'auto';
  a.addEventListener('timeupdate', renderTime);
  a.addEventListener('loadedmetadata', renderTime);
  a.addEventListener('play', renderBar);
  a.addEventListener('pause', renderBar);
  a.addEventListener('ended', renderBar);
  L.audio = a;
  return a;
}

/** openReading listening testi açınca çağırır. */
export function onOpen(t) {
  if (L.id !== t.id) { stopAudio(); Object.assign(L, { id: t.id, part: -1, error: null }); }
  renderBar();
  onPart(C.reading.part);
}

/** Part sekmesi değişti: pratik modunda o part'ın sesi yüklenir (çalmaya başlamaz). */
export function onPart(i) {
  const t = C.store.getReading(L.id);
  if (!t || i === L.part) return;
  loadPart(t, i, { play: false });
}

async function loadPart(t, i, { play = false, prompt = false } = {}) {
  const a = audioEl();
  L.part = i;
  L.error = null;
  L.loading = true;
  renderBar();
  try {
    const root = await getRootHandle({ prompt });
    if (!root) throw Object.assign(new Error('Cambridge klasörü bağlı değil ya da erişim izni yok.'), { code: (await storedRoot()) ? 'perm' : 'noroot' });
    a.src = await audioUrl(t.content.parts[i].audio, root);
    if (play) await a.play();
  } catch (e) {
    a.removeAttribute('src');
    L.error = e;
  }
  L.loading = false;
  renderBar();
}

function stopAudio() {
  if (!L.audio) return;
  L.audio.pause();
  L.audio.removeAttribute('src');
  L.audio.load();
}

/** Liste ya da başka sayfaya geçince ses durur. */
export function leaveListening() {
  if (C?.state.view === 'reading') return;
  stopAudio();
  L.id = null;
  L.part = -1;
}

function renderBar() {
  const bar = $('#ls-bar');
  const t = C.store.getReading(L.id);
  if (!bar || !t) return;
  const a = audioEl();
  if (L.error) {
    const perm = L.error.code === 'perm';
    bar.innerHTML = `<div class="ls-warn">${ic('alert')} <span>${esc(perm ? 'Ses klasörüne erişim için izin gerekiyor.' : L.error.message)}</span>
      <button type="button" class="primary" data-ls="${perm ? 'grant' : 'pick'}">${perm ? 'İzin ver' : 'Klasörü bağla'}</button></div>`;
    return;
  }
  const partTitle = t.content.parts[L.part]?.title || '';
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
  if (!a || !time) return;
  time.textContent = `${fmt(a.currentTime)} / ${fmt(a.duration)}`;
  const seek = $('#ls-bar .ls-seek');
  if (seek && document.activeElement !== seek && a.duration) seek.value = String(Math.round((a.currentTime / a.duration) * 1000));
}

function toggle() {
  const a = audioEl();
  const t = C.store.getReading(L.id);
  if (!a.src) { if (t) loadPart(t, L.part < 0 ? 0 : L.part, { play: true, prompt: true }); return; }
  if (a.paused) a.play().catch((e) => { L.error = e; renderBar(); }); else a.pause();
}

/** Test sayfasındaki çubuk tıklamaları (openReading bağlar). */
export function onBarClick(e) {
  const act = e.target.closest('[data-ls]')?.dataset.ls;
  if (!act) return;
  const a = audioEl();
  const t = C.store.getReading(L.id);
  if (act === 'toggle') toggle();
  else if (act === 'back') a.currentTime = Math.max(0, a.currentTime - 5);
  else if (act === 'fwd') a.currentTime = Math.min(a.duration || 0, a.currentTime + 5);
  else if (act === 'grant' && t) loadPart(t, Math.max(0, L.part), { prompt: true });
  else if (act === 'pick' && t) pickRoot().then((h) => { if (h) loadPart(t, Math.max(0, L.part)); });
}
export function onBarInput(e) {
  const a = L.audio;
  if (e.target.classList.contains('ls-seek') && a?.duration) a.currentTime = (Number(e.target.value) / 1000) * a.duration;
}

/** Test sayfasında klavye: Boşluk oynat/durdur (yazı alanında değilken). İşlendiyse true. */
export function listeningKey(e, typing) {
  if (typing || e.key !== ' ' || !isListening(C.store.getReading(L.id))) return false;
  if (e.target.closest?.('button, input[type=range]')) return false; // düğmede Boşluk zaten tıklar
  e.preventDefault();
  toggle();
  return true;
}

const $ = (sel, root = document) => root.querySelector(sel);
