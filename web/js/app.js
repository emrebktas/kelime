import * as store from './store.js';
import * as sync from './sync.js';
import { nowSec } from './srs.js';
import { initFsp, showFsp, fspBack, fspRemote, flushFsp } from './fsp.js';
import { initSpeaking, showSpeaking, speakingBack, leaveSpeaking } from './speaking.js';
import { initGerman, showGerman, germanBack, germanKey } from './german.js';
import { initAdmin, showAdmin, adminBack, refreshAdmin, isAdmin } from './admin.js';
import { initListening, showListenings, isListening, onOpen as listeningOpen, onPart as listeningPart, onBarClick as listeningBarClick, onBarInput as listeningBarInput, listeningKey, leaveListening, examRunning as listeningExamRunning, beforeCheck as listeningBeforeCheck } from './listening.js';
import { svg, ICON, ic } from './icons.js';
import { normalizeWriting } from './mock-core.js';
import { initMock, showMocks, resumeMock, mockActive, mockActAllowed, mockBack, mockAct, mockNavBack, onReadingOpen as mockReadingOpen, onListeningDone } from './mock.js';

// Android uygulaması (Capacitor) içinde mi çalışıyoruz? Orada bazı işler yerel eklentilerle yapılır.
const Cap = window.Capacitor;
const isNative = !!Cap?.isNativePlatform?.();
const plugin = (name) => (isNative ? Cap.registerPlugin(name) : null);
const NativeTTS = plugin('TextToSpeech');
const NativeApp = plugin('App');
const NativeFS = plugin('Filesystem');
const NativeShare = plugin('Share');
const NativeNotif = plugin('LocalNotifications');

// Başka bir sitenin içine gömülmeyi engelle (tıklama tuzağına karşı)
if (window.top !== window.self) {
  document.documentElement.innerHTML = '';
  window.top.location = window.self.location.href;
  throw new Error('Kelime başka bir sayfanın içinde çalışmaz.');
}

/* =========================================================== yardımcılar */

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// [kod, Türkçe ad, konuşma dili etiketi]
const LANGS = [
  ['en', 'İngilizce', 'en-GB'], ['de', 'Almanca', 'de-DE'], ['fr', 'Fransızca', 'fr-FR'],
  ['es', 'İspanyolca', 'es-ES'], ['it', 'İtalyanca', 'it-IT'], ['nl', 'Felemenkçe', 'nl-NL'],
  ['pt', 'Portekizce', 'pt-PT'], ['ru', 'Rusça', 'ru-RU'], ['ar', 'Arapça', 'ar-SA'],
  ['ja', 'Japonca', 'ja-JP'], ['zh', 'Çince', 'zh-CN'], ['ko', 'Korece', 'ko-KR'], ['tr', 'Türkçe', 'tr-TR'],
];
const LANG_WORDS = {
  english: 'en', ingilizce: 'en', german: 'de', almanca: 'de', deutsch: 'de', french: 'fr', fransızca: 'fr',
  spanish: 'es', ispanyolca: 'es', italian: 'it', italyanca: 'it', russian: 'ru', rusça: 'ru', turkish: 'tr', türkçe: 'tr',
};
const langInfo = (code) => LANGS.find((l) => l[0] === code) || [code, (code || '?').toUpperCase(), code];
const langName = (code) => langInfo(code)[1];
const DIRECTIONS = { front: 'Kelime → Türkçe', back: 'Türkçe → Kelime', mixed: 'Karışık' };
const ROLES = { owner: 'Sahip', editor: 'Düzenleyebilir', viewer: 'Görüntüleyebilir' };

// Simgeler ortak modülde (js/icons.js): app.js ve FSP ekranları aynı seti kullanır.

const prefs = (() => {
  try { return JSON.parse(localStorage.getItem('kelime.prefs')) || {}; } catch { return {}; }
})();
const savePrefs = () => { try { localStorage.setItem('kelime.prefs', JSON.stringify(prefs)); } catch { /* yok say */ } };

const state = {
  view: 'home',       // home | deck | study
  decks: [],
  deckId: null,
  search: '',
  cards: new Map(),
  selected: new Set(),
  study: null,        // { res, flipped, reverse, busy, timer }
  profileName: '',
};
const main = $('#main');
const deckById = (id) => state.decks.find((d) => d.id === id);
const isMobile = () => matchMedia('(max-width: 760px)').matches;

function toast(msg, kind = 'info', ms = 3200) {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  $('#toast-root').append(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 260); }, ms);
  return el;
}

async function guard(fn) {
  try { return await fn(); } catch (e) { console.error(e); toast(e.message || String(e), 'error', 5000); }
}

function timeAgo(date) {
  const s = Math.round((Date.now() - new Date(date).getTime()) / 1000);
  if (s < 45) return 'az önce';
  if (s < 3600) return `${Math.round(s / 60)} dk önce`;
  if (s < 86400) return `${Math.round(s / 3600)} sa önce`;
  return new Date(date).toLocaleDateString('tr-TR', { day: 'numeric', month: 'short' });
}

/* =========================================================== tema / ses */

function applyTheme() {
  const mode = prefs.theme || 'system';
  const dark = mode === 'dark' || (mode === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  $('meta[name=theme-color]').content = dark ? '#1F1E1D' : '#D8CFBE';
  const [tIc, tLb] = { system: [ICON.monitor, 'Sistem'], light: [ICON.sun, 'Açık'], dark: [ICON.moon, 'Koyu'] }[mode];
  $('#btn-theme').innerHTML = `<span class="ic" aria-hidden="true">${tIc}</span><span class="lb">${tLb}</span>`;
  $('#btn-theme').title = `Tema: ${tLb}`;
  $('#btn-theme').setAttribute('aria-label', `Tema: ${tLb}`);
  const vol = Math.round((prefs.volume ?? 1) * 100);
  $('#btn-autospeak').innerHTML = `<span class="ic" aria-hidden="true">${vol === 0 ? ICON.volumeX : prefs.autoSpeak ? ICON.speaker : ICON.volume1}</span><span class="lb">Ses %${vol}</span>`;
  $('#btn-autospeak').title = `Seslendirme ayarları · otomatik seslendirme ${prefs.autoSpeak ? 'açık' : 'kapalı'}`;
  $('#btn-autospeak').setAttribute('aria-label', `Seslendirme ayarları, ses %${vol}`);
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);

/** Masaüstünde sol çubuk gizlenebilir; gizliyken sol kenara gelince kayarak açılır. */
function applyRail() {
  const hidden = !!prefs.railHidden;
  document.body.classList.toggle('rail-hidden', hidden);
  const b = $('#btn-rail');
  if (!b) return;
  b.innerHTML = `<span class="ic" aria-hidden="true">${hidden ? ICON.panelOpen : ICON.panel}</span><span class="lb">${hidden ? 'Sabitle' : 'Gizle'}</span>`;
  b.title = hidden ? 'Çubuğu sabitle (hep görünsün)' : 'Çubuğu gizle (sol kenara gelince açılır)';
  b.setAttribute('aria-label', hidden ? 'Kenar çubuğunu sabitle' : 'Kenar çubuğunu gizle');
}

// Android'in uygulama içi tarayıcısında web seslendirmesi olmayabilir; orada yerel eklenti kullanılır
const webSpeech = 'speechSynthesis' in window ? window.speechSynthesis : null;
let voices = [];
const loadVoices = () => { voices = webSpeech?.getVoices() || []; };
webSpeech?.addEventListener?.('voiceschanged', loadVoices);
loadVoices();
const warnedLangs = new Set();

// Mac'in eğlence amaçlı sesleri (Grandpa, Rocko, Bubbles…) her dilde listelenir ama kelime okumaya uygun değil
const NOVELTY_VOICE = /\b(albert|bad news|bahh|bells|boing|bubbles|cellos|eddy|flo|fred|good news|grandma|grandpa|jester|junior|kathy|organ|ralph|reed|rocko|sandy|shelley|superstar|trinoids|whisper|wobble|zarvox)\b/i;
const voiceLang = (v) => v.lang.toLowerCase().replace(/_/g, '-');

/** Bu dildeki kullanılabilir sesler. */
function langVoices(lang) {
  const base = (langInfo(lang)[2] || lang).toLowerCase().split('-')[0];
  return voices.filter((v) => voiceLang(v).split('-')[0] === base && !NOVELTY_VOICE.test(v.name));
}

// Kullanıcının seçtiği ses; yoksa o dilin en güvenilir sesi. Cihazın kendi (yerel) sesleri öne alınır:
// Chrome'un internetten çalışan "Google" sesleri (özellikle Mac'te) cevap vermeyince sessizce sistemin
// İngilizce sesine düşüp Almancayı İngilizce aksanla okuyabiliyor. Edge'in "Natural" sesleri güvenilir, onlar en önde.
function pickVoice(lang) {
  const chosen = prefs.voices?.[lang] && langVoices(lang).find((v) => v.voiceURI === prefs.voices[lang]);
  return chosen || bestVoice(lang);
}
function bestVoice(lang) {
  const list = langVoices(lang);
  const tag = (langInfo(lang)[2] || lang).toLowerCase();
  const score = (v) => (voiceLang(v) === tag ? 4 : 0) + (/natural|neural/i.test(v.name) ? 3 : 0)
    + (v.localService ? 2 : 0) + (/enhanced|premium|siri/i.test(v.name) ? 1 : 0);
  return list.sort((a, b) => score(b) - score(a))[0] || null;
}

function stopSpeech() {
  if (NativeTTS) NativeTTS.stop().catch(() => {});
  else webSpeech?.cancel();
}

// Android: telefonun kendi metin okuma motoru (Google TTS, Samsung TTS…).
// Sadece dil vermek yetmiyor: bazı motorlar o dili yükleyemeyince sessizce önceki sesle (çoğu zaman İngilizce)
// okumaya devam ediyor. Bu yüzden o dilin sesi listeden açıkça seçilir; hiç yoksa yanlış aksanla okumak yerine uyarılır.
const nativeLangChecked = new Map();
let nativeVoices = null;
function nativeVoiceIndex(tag) {
  const want = tag.toLowerCase();
  const base = want.split('-')[0];
  const norm = (v) => String(v.lang || '').toLowerCase().replace(/_/g, '-');
  let best = -1;
  let bestScore = -1;
  nativeVoices.forEach((v, i) => {
    if (norm(v).split('-')[0] !== base) return;
    // tam bölge eşleşmesi + internetsiz çalışan ses öncelikli
    const score = (norm(v) === want ? 4 : 0) + (v.localService ? 2 : 0) + (/local/i.test(v.voiceURI || '') ? 1 : 0);
    if (score > bestScore) { best = i; bestScore = score; }
  });
  return best;
}
function warnNoVoice(lang) {
  toast(`Telefonda ${langName(lang)} ses verisi yok, bu yüzden doğru aksanla okunamıyor. Ayarlar › Genel yönetim (ya da Sistem) › Dil › Metin okuma çıkışı bölümünden ${langName(lang)} sesini indir, sonra uygulamayı yeniden aç.`, 'info', 9000);
}
async function nativeSpeak(text, lang) {
  const tag = langInfo(lang)[2] || lang;
  if (!nativeVoices) {
    nativeVoices = await NativeTTS.getSupportedVoices().then((r) => r.voices || []).catch(() => []);
  }
  const voice = nativeVoices.length ? nativeVoiceIndex(tag) : -1;
  if (!nativeLangChecked.has(tag)) {
    const supported = await NativeTTS.isLanguageSupported({ lang: tag }).then((r) => r.supported).catch(() => true);
    // Ses listesi alınabildiyse o dilde ses olmalı; alınamadıysa motorun cevabına güvenilir
    const ok = supported && (!nativeVoices.length || voice >= 0);
    nativeLangChecked.set(tag, ok);
    if (!ok) warnNoVoice(lang);
  }
  if (!nativeLangChecked.get(tag)) return;
  try {
    await NativeTTS.stop().catch(() => {});
    await NativeTTS.speak({
      text, lang: tag, rate: speechRate(), volume: speechVolume(), pitch: 1.0, category: 'playback',
      ...(voice >= 0 ? { voice } : {}),
    });
  } catch (e) {
    console.warn('Seslendirme hatası', e);
  }
}
/** Uygulamaya geri dönünce ses listesi yeniden okunur (bu arada ses paketi indirilmiş olabilir). */
function resetNativeVoices() {
  nativeVoices = null;
  nativeLangChecked.clear();
}

/** Tarayıcının ses listesi ilk açılışta boş gelebilir; en fazla 1,5 sn yüklenmesi beklenir. */
function voicesReady() {
  loadVoices();
  if (voices.length || !webSpeech) return Promise.resolve();
  return new Promise((res) => {
    const done = () => { loadVoices(); res(); };
    webSpeech.addEventListener?.('voiceschanged', done, { once: true });
    setTimeout(done, 1500);
  });
}

async function speak(text, lang) {
  if (!text) return;
  if (NativeTTS) { nativeSpeak(text, lang); return; }
  if (!webSpeech) { toast('Bu cihazda seslendirme desteklenmiyor.', 'info'); return; }
  if (!voices.length) await voicesReady();
  const voice = pickVoice(lang);
  if (!voice) {
    const base = (langInfo(lang)[2] || lang).split('-')[0];
    if (!warnedLangs.has(base)) {
      warnedLangs.add(base);
      toast(`Bu cihazda ${langName(lang)} ses bulunamadı. Cihazın konuşma ayarlarından ${langName(lang)} ses paketi ekleyebilirsin.`, 'info', 6000);
    }
    return;
  }
  stopSpeech();
  const u = new SpeechSynthesisUtterance(text);
  u.voice = voice;
  u.lang = voice.lang;
  u.volume = speechVolume();
  u.rate = speechRate();
  webSpeech.speak(u);
}

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const speechVolume = () => clamp(prefs.volume ?? 1, 0, 1);
const speechRate = () => clamp(prefs.rate ?? 0.95, 0.5, 1.5);

function speechSettingsModal() {
  const lang = deckById(state.deckId)?.language || 'en';
  const sample = { en: 'abundant', de: 'die Erfahrung', fr: 'bonjour', es: 'hola', it: 'ciao' }[lang] || 'hello';
  const form = openModal(`
    <h2>Seslendirme</h2>
    <label class="radio"><input type="checkbox" name="auto" ${prefs.autoSpeak ? 'checked' : ''}>
      Kart açılınca kelimeyi otomatik seslendir</label>
    ${sync.enabled ? `<label class="radio"><input type="checkbox" name="chatsound" ${prefs.chatSound !== false ? 'checked' : ''}>
      Yeni mesaj gelince bildirim sesi çal</label>` : ''}
    <label>Ses seviyesi <small id="vol-val">%${Math.round(speechVolume() * 100)}</small>
      <input type="range" name="volume" min="0" max="100" step="5" value="${Math.round(speechVolume() * 100)}"></label>
    <label>Konuşma hızı <small id="rate-val">${speechRate().toFixed(2)}×</small>
      <input type="range" name="rate" min="50" max="150" step="5" value="${Math.round(speechRate() * 100)}"></label>
    ${NativeTTS ? '' : `<label>Ses <small>${esc(langName(lang))}</small>
      <select name="voice"><option value="">Yükleniyor…</option></select></label>`}
    <p class="muted" style="font-size:12.5px">Bu ses seviyesi cihazın genel sesinden bağımsızdır. Bazı tarayıcılar (özellikle iPhone/iPad'de Safari) ses seviyesi ayarını desteklemez; orada cihazın kendi ses tuşlarını kullan.</p>
    <div class="modal-actions">
      <button type="button" data-try>${ic('play')} Dene</button>
      <span class="spacer"></span>
      <button type="submit" class="primary">Tamam</button>
    </div>`, { onSubmit: () => {} });
  const save = () => {
    prefs.autoSpeak = $('[name=auto]', form).checked;
    if ($('[name=chatsound]', form)) prefs.chatSound = $('[name=chatsound]', form).checked;
    prefs.volume = +$('[name=volume]', form).value / 100;
    prefs.rate = +$('[name=rate]', form).value / 100;
    $('#vol-val', form).textContent = `%${Math.round(prefs.volume * 100)}`;
    $('#rate-val', form).textContent = `${prefs.rate.toFixed(2)}×`;
    savePrefs();
    applyTheme();
  };
  form.addEventListener('input', save);
  // Ses seçimi (tarayıcıda): kelime yanlış aksanla okunuyorsa listeden başka bir ses seçilebilir
  const sel = $('[name=voice]', form);
  if (sel) {
    voicesReady().then(() => {
      const list = langVoices(lang);
      const auto = bestVoice(lang);
      sel.innerHTML = list.length
        ? `<option value="">Otomatik${auto ? ` (${esc(auto.name)})` : ''}</option>${list.map((v) => `<option value="${esc(v.voiceURI)}" ${prefs.voices?.[lang] === v.voiceURI ? 'selected' : ''}>${esc(v.name)}${v.localService ? '' : ' · internet'}</option>`).join('')}`
        : `<option value="">Bu cihazda ${esc(langName(lang))} ses yok</option>`;
      sel.disabled = !list.length;
    });
    sel.addEventListener('change', () => {
      prefs.voices = { ...(prefs.voices || {}) };
      if (sel.value) prefs.voices[lang] = sel.value; else delete prefs.voices[lang];
      savePrefs();
      speak(sample, lang);
    });
  }
  // Kaydırıcı bırakılınca örnek kelimeyi yeni ayarla oku
  $$('input[type=range]', form).forEach((r) => r.addEventListener('change', () => speak(sample, lang)));
  $('[data-try]', form).addEventListener('click', () => speak(sample, lang));
}

/* =========================================================== modal */

let modalOnClose = null;

function openModal(html, { onSubmit, onClose, wide } = {}) {
  closeModal();
  const root = $('#modal-root');
  root.innerHTML = `<div class="backdrop"><form class="modal ${wide ? 'wide' : ''}" novalidate>${html}</form></div>`;
  const form = $('form', root);
  modalOnClose = onClose || null;
  $('.backdrop', root).addEventListener('mousedown', (e) => { if (e.target === e.currentTarget) closeModal(); });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (form.dataset.busy) return;
    form.dataset.busy = '1';
    $$('button[type=submit]', form).forEach((b) => { b.disabled = true; });
    try {
      const r = await onSubmit?.(form);
      if (r !== false) closeModal();
    } catch (err) {
      toast(err.message || String(err), 'error', 5000);
    } finally {
      delete form.dataset.busy;
      $$('button[type=submit]', form).forEach((b) => { b.disabled = false; });
    }
  });
  form.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); form.requestSubmit(); }
  });
  $$('[data-close]', form).forEach((b) => b.addEventListener('click', closeModal));
  if (!isMobile()) setTimeout(() => ($('[autofocus]', form) || $('input,textarea,select,button', form))?.focus(), 0);
  return form;
}

function closeModal() {
  const cb = modalOnClose;
  modalOnClose = null;
  const wasOpen = modalOpen();
  $('#modal-root').innerHTML = '';
  cb?.();
  // Pencere açıkken gelen uzak değişiklikleri şimdi ekrana yansıt
  if (wasOpen && remoteDirty && !modalOpen()) onRemoteChange();
}
const modalOpen = () => !!$('#modal-root .backdrop');

function confirmBox(message, { ok = 'Evet', danger = false, title = 'Emin misin?' } = {}) {
  return new Promise((resolve) => {
    let yes = false;
    openModal(`
      <h2>${esc(title)}</h2>
      <p class="muted">${esc(message)}</p>
      <div class="modal-actions">
        <button type="button" data-close>Vazgeç</button>
        <button type="submit" class="${danger ? 'danger' : 'primary'}" autofocus>${esc(ok)}</button>
      </div>`, { onSubmit: () => { yes = true; }, onClose: () => resolve(yes) });
  });
}

const langOptions = (sel) => {
  const list = LANGS.some((l) => l[0] === sel) ? LANGS : [...LANGS, [sel, sel.toUpperCase()]];
  return list.map(([c, n]) => `<option value="${esc(c)}" ${c === sel ? 'selected' : ''}>${esc(n)} (${esc(c)})</option>`).join('');
};
const dirOptions = (sel) => Object.entries(DIRECTIONS)
  .map(([v, n]) => `<option value="${v}" ${v === sel ? 'selected' : ''}>${n}</option>`).join('');

/* =========================================================== kenar çubuğu ve hesap */

const num = (n, cls) => `<span class="${n ? cls : 'zero'}">${n}</span>`;

function refreshDecks() {
  state.decks = store.getDecks();
  renderSidebar();
}

function renderSidebar() {
  $('#deck-list').innerHTML = state.decks.length
    ? state.decks.map((d) => `
      <button class="deck-item ${d.id === state.deckId && state.view !== 'home' ? 'active' : ''}" data-deck="${d.id}" title="${esc(d.name)}">
        <span class="deck-name">${esc(d.name)}</span>
        <span class="meta">${d.shared || d.role !== 'owner' ? ICON.users : ''}<span class="lang">${esc(d.language.toUpperCase())}</span></span>
        <span class="counts">${num(d.new, 'n-new')}${num(d.learn, 'n-learn')}${num(d.review, 'n-review')}</span>
      </button>`).join('')
    : '<div class="empty-side">Henüz deste yok. “+ Yeni deste” ile oluştur ya da bir JSON dosyası içe aktar.</div>';
  $('#btn-join').classList.toggle('hidden', !sync.enabled);
  $('#nav-home')?.classList.toggle('active', state.view === 'home');
  $('#nav-decks')?.classList.toggle('active', ['decks', 'deck', 'study'].includes(state.view));
  document.body.classList.toggle('in-study', state.view === 'study');
  // Telefonda alttaki sekme çubuğu tam ekran gereken görünümlerde gizlenir
  document.body.classList.toggle('focus-view', ['study', 'reading', 'essay', 'fsp-run', 'speaking-run', 'mock-writing'].includes(state.view));
  document.body.classList.toggle('mock-on', mockActive()); // deneme sürerken kenar çubuğu ve menü gizli
  $('#nav-mock')?.classList.toggle('active', String(state.view).startsWith('mock'));
  $('#nav-essays')?.classList.toggle('active', ['essays', 'essay', 'phrases', 'criteria', 'structures'].includes(state.view));
  const onListening = state.view === 'listenings' || (state.view === 'reading' && isListening(store.getReading(state.readingId)));
  $('#nav-reading')?.classList.toggle('active', !onListening && ['readings', 'reading'].includes(state.view));
  $('#nav-listening')?.classList.toggle('active', onListening);
  $('#nav-fsp')?.classList.toggle('active', ['fsp', 'fsp-run'].includes(state.view));
  $('#nav-speaking')?.classList.toggle('active', String(state.view).startsWith('speaking'));
  $('#nav-ielts')?.classList.toggle('active', !!$('#ielts-pop .nav-btn.active'));
  $('#nav-german')?.classList.toggle('active', String(state.view).startsWith('german'));
  $('#nav-admin')?.classList.toggle('active', String(state.view).startsWith('admin'));
  if (!String(state.view).startsWith('speaking')) leaveSpeaking(); // mikrofon ve kayıt açık kalmasın
  leaveListening(); // test sayfasından çıkınca ses durur
  document.body.classList.toggle('reading-on', state.view === 'reading');
  renderChatBadges();
  checkFigDock();
  renderAccount();
}

function syncLine() {
  const s = sync.status;
  if (s.state === 'disabled') return { dot: '', text: 'Sadece bu cihazda' };
  if (s.state === 'signed-out') return { dot: '', text: 'Senkron için giriş yap' };
  if (s.state === 'syncing') return { dot: 'syncing', text: 'Eşitleniyor…' };
  if (s.state === 'offline') return { dot: 'offline', text: s.pending ? 'Çevrimdışı · değişiklikler bekliyor' : 'Çevrimdışı' };
  if (s.state === 'error') return { dot: 'error', text: `Senkron hatası: ${s.error}` };
  if (s.pending) return { dot: 'pending', text: 'Değişiklikler gönderilecek' };
  if (s.lastSync) return { dot: 'ok', text: `Eşitlendi · ${timeAgo(s.lastSync)}` };
  return { dot: 'syncing', text: 'Bağlanıyor…' };
}

function renderAccount() {
  const u = sync.user();
  const name = u ? (state.profileName || u.user_metadata?.display_name || u.email.split('@')[0]) : '';
  const line = syncLine();
  $('#account-btn').innerHTML = u
    ? `<span class="avatar">${esc(name.charAt(0).toLocaleUpperCase('tr'))}</span>
       <span class="acc-name">${esc(name)}</span>
       <span class="acc-sync" title="${esc(line.text)}"><span class="dot ${line.dot}"></span>${esc(line.text)}</span>`
    : `<span class="avatar off">?</span>
       <span class="acc-name">${sync.enabled ? 'Giriş yap' : 'Hesapsız mod'}</span>
       <span class="acc-sync">${esc(line.text)}</span>`;
  $('#topbar-sync').innerHTML = u && line.dot ? `<span class="dot ${line.dot}" title="${esc(line.text)}"></span>` : '';
}
setInterval(renderAccount, 30_000);

function authModal(tab = 'signin') {
  if (!sync.enabled) return accountModal();
  const signup = tab === 'signup';
  const form = openModal(`
    <h2>${signup ? 'Hesap oluştur' : 'Giriş yap'}</h2>
    <div class="tabs">
      <button type="button" data-tab="signin" class="${signup ? '' : 'on'}">Giriş yap</button>
      <button type="button" data-tab="signup" class="${signup ? 'on' : ''}">Kayıt ol</button>
    </div>
    <p class="muted" style="font-size:13px">Hesabınla desteler ve çalışma ilerlemen tüm cihazlarında eşitlenir, desteleri başkalarıyla paylaşabilirsin.</p>
    ${signup ? '<label>Adın<input name="name" autocomplete="nickname" placeholder="Paylaşılan destelerde görünür" autofocus></label>' : ''}
    <label>E-posta<input name="email" type="email" autocomplete="email" ${signup ? '' : 'autofocus'}></label>
    <label>Şifre<input name="password" type="password" autocomplete="${signup ? 'new-password' : 'current-password'}" minlength="6"></label>
    ${signup ? '' : '<button type="button" class="link-btn" data-forgot>Şifremi unuttum</button>'}
    ${store.getDecks().length && store.isLocalUser() ? '<div class="info-box">Bu cihazdaki desteler giriş yaptığın hesaba aktarılacak.</div>' : ''}
    <div class="modal-actions">
      <button type="button" data-close>Vazgeç</button>
      <button type="submit" class="primary">${signup ? 'Kayıt ol' : 'Giriş yap'}</button>
    </div>`, {
    onSubmit: async (f) => {
      const fd = Object.fromEntries(new FormData(f));
      const email = fd.email.trim();
      if (!email || !fd.password) { toast('E-posta ve şifre gerekli.', 'error'); return false; }
      if (signup) {
        const { needsConfirm } = await sync.signUp(email, fd.password, (fd.name || '').trim() || email.split('@')[0]);
        if (needsConfirm) {
          openModal(`<h2>E-postanı onayla</h2>
            <p>${esc(email)} adresine bir onay bağlantısı gönderdik. Bağlantıya tıkladıktan sonra buradan giriş yapabilirsin.</p>
            <div class="modal-actions"><button type="submit" class="primary">Tamam</button></div>`, { onSubmit: () => authModal('signin') });
          return false;
        }
      } else {
        await sync.signIn(email, fd.password);
      }
      toast('Giriş yapıldı. Veriler eşitleniyor…', 'success');
    },
  });
  $$('[data-tab]', form).forEach((b) => b.addEventListener('click', () => authModal(b.dataset.tab)));
  $('[data-forgot]', form)?.addEventListener('click', () => guard(async () => {
    const email = $('[name=email]', form).value.trim();
    if (!email) { toast('Önce e-posta adresini yaz.', 'info'); return; }
    await sync.sendPasswordReset(email);
    toast('Şifre sıfırlama bağlantısı e-postana gönderildi.', 'success', 5000);
  }));
}

function recoveryModal() {
  openModal(`
    <h2>Yeni şifre belirle</h2>
    <label>Yeni şifre<input name="password" type="password" autocomplete="new-password" minlength="6" autofocus></label>
    <div class="modal-actions"><button type="submit" class="primary">Kaydet</button></div>`, {
    onSubmit: async (f) => {
      await sync.updatePassword($('[name=password]', f).value);
      toast('Şifren güncellendi.', 'success');
    },
  });
}

function accountModal() {
  const u = sync.user();
  if (sync.enabled && !u) return authModal();
  const line = syncLine();
  const form = openModal(`
    <h2>${u ? 'Hesap ve cihaz' : 'Bu cihaz'}</h2>
    ${u ? `
      <label>Adın <small>paylaşılan destelerde ve geçmişte görünür</small>
        <input name="name" value="${esc(state.profileName || u.user_metadata?.display_name || '')}"></label>
      <div class="muted" style="font-size:13px">${esc(u.email)}</div>` : `
      <div class="info-box">Senkron yapılandırılmadığı için veriler sadece bu cihazda saklanıyor.</div>`}
    ${u ? `<label>Çalışma panosunda beni kimler görsün?
      <select name="visibility">
        <option value="shared" ${board.myVisibility === 'shared' ? 'selected' : ''}>Ortak destede olduklarım</option>
        <option value="everyone" ${board.myVisibility === 'everyone' ? 'selected' : ''}>Uygulamayı kullanan herkes</option>
        <option value="nobody" ${board.myVisibility === 'nobody' ? 'selected' : ''}>Kimse (sadece ben)</option>
      </select></label>` : ''}
    <label>Cihaz adı <small>değişiklik geçmişinde görünür</small>
      <input name="device" value="${esc(store.deviceName())}"></label>
    ${u ? `<div style="display:flex;align-items:center;gap:8px;font-size:13px">
      <span class="dot ${line.dot}"></span><span style="flex:1">${esc(line.text)}</span>
      <button type="button" data-sync>Şimdi eşitle</button></div>` : ''}
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button type="button" data-backup>Tüm verileri yedekle (JSON)</button>
    </div>
    <div class="modal-actions">
      ${u ? '<button type="button" class="danger-ghost" data-logout>Çıkış yap</button><span class="spacer"></span>' : ''}
      <button type="button" data-close>Kapat</button>
      <button type="submit" class="primary">Kaydet</button>
    </div>`, {
    onSubmit: async (f) => {
      const fd = Object.fromEntries(new FormData(f));
      store.setDeviceName(fd.device);
      if (u && fd.visibility && fd.visibility !== board.myVisibility) {
        await sync.setBoardVisibility(fd.visibility);
        board.myVisibility = fd.visibility;
        if (state.view === 'home') loadBoard();
      }
      if (u && fd.name.trim() && fd.name.trim() !== state.profileName) {
        await sync.updateProfile(fd.name.trim());
        state.profileName = fd.name.trim();
      }
      renderAccount();
      toast('Kaydedildi.', 'success', 1500);
    },
  });
  $('[data-sync]', form)?.addEventListener('click', () => guard(async () => { await sync.syncNow(); accountModal(); }));
  $('[data-backup]', form).addEventListener('click', () => guard(
    () => download(`kelime-yedek-${new Date().toISOString().slice(0, 10)}.json`, store.exportBackup()),
  ));
  $('[data-logout]', form)?.addEventListener('click', () => guard(async () => {
    const pending = store.hasUnsynced();
    const ok = await confirmBox(pending
      ? 'Henüz sunucuya gönderilmemiş değişiklikler var ve çıkış yaparsan kaybolacaklar. Yine de çıkılsın mı?'
      : 'Bu cihazdaki veriler temizlenecek. Tekrar giriş yaptığında hepsi sunucudan geri gelir.', { ok: 'Çıkış yap', danger: pending });
    if (!ok) return accountModal();
    await sync.signOut();
    state.deckId = null;
    refreshDecks();
    showHome();
    toast('Çıkış yapıldı.');
  }));
}

/* =========================================================== ana sayfa */

const EXAMPLE_JSON = `{
  "deck": "IELTS Kelimeler",
  "language": "en",
  "cards": [
    {
      "word": "abundant",
      "translation": "bol, bereketli",
      "sentence": "The region has abundant natural resources.",
      "synonyms": ["plentiful", "ample", "copious"]
    }
  ]
}`;

function setTitle(t) { $('#topbar-title').textContent = t; }

function showHome() {
  leaveStudy();
  state.view = 'home';
  renderSidebar();
  setTitle('Kelime');
  main.innerHTML = homeHtml();
  loadBoard();
  loadActivity();
}

/** Başka cihazdan değişiklik gelince: ekranı baştan çizmeden sadece değişen parçaları yenile
 *  (kaydırma yeri, pano ve odak yerinde kalır, ekran yanıp sönmez). */
function refreshHome() {
  const page = main.firstElementChild;
  const tmp = document.createElement('div');
  tmp.innerHTML = homeHtml();
  const fresh = tmp.firstElementChild;
  if (!page || !fresh) { showHome(); return; }
  // Pano ve akış kendi verisini kendisi yükler: üst bir bölüm baştan çizilse bile dolu hâlleri korunur
  const live = { board: [$('#board'), loadBoard], activity: [$('#activity'), loadActivity] };
  patchNode(page, fresh);
  for (const [id, [before, load]] of Object.entries(live)) {
    const now = $(`#${id}`);
    if (!now) continue;
    if (before && now !== before) now.replaceWith(before);
    else if (!before) load();
  }
}

function patchNode(old, fresh) {
  if (old.id && old.id === fresh.id && ['board', 'activity'].includes(old.id)) return; // pano ve akış kendi kendini yeniler
  if (old.outerHTML === fresh.outerHTML) return;
  const sameShell = old.tagName === fresh.tagName && old.className === fresh.className
    && old.children.length === fresh.children.length && old.children.length > 0
    && [...old.attributes].every((a) => fresh.getAttribute(a.name) === a.value)
    && old.attributes.length === fresh.attributes.length;
  if (!sameShell) { old.replaceWith(fresh); return; }
  const a = [...old.children];
  const b = [...fresh.children];
  // Yazı düğümleri farklıysa (ör. başlıktaki metin) kabuğu da yenile
  const text = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('');
  if (text(old) !== text(fresh)) { old.replaceWith(fresh); return; }
  a.forEach((el, i) => patchNode(el, b[i]));
}

function homeHtml() {
  const due = state.decks.reduce((a, d) => a + d.new + d.learn + d.review, 0);
  return `
    <div class="page">
      <div class="hero">
        <div>
          <h1>Merhaba${state.profileName ? `, ${esc(state.profileName)}` : ''}</h1>
          <div class="muted">${state.decks.length
            ? (due ? `Bugün toplam <b>${due}</b> kart seni bekliyor.` : 'Bugünlük her şey tamam. Harika iş!')
            : 'Başlamak için bir deste oluştur.'}</div>
        </div>
        <div class="head-actions">
          ${sync.enabled && !sync.user() ? '<button data-act="account">Giriş yap / Kayıt ol</button>' : ''}
          ${sync.enabled ? '<button data-act="join">Kodla katıl</button>' : ''}
          <button class="primary" data-act="new-deck">+ Yeni deste</button>
        </div>
      </div>
      ${studyTimePanel()}
      <div class="home-grid ${sync.enabled && sync.user() ? '' : 'solo'}">
        <section class="home-decks">
          <div class="sec-head"><h3>Destelerin</h3>${state.decks.length > 6 ? `<button class="ghost" data-act="decks">Tümü (${state.decks.length}) →</button>` : ''}</div>
          ${state.decks.length ? `<div class="tiles">${state.decks.slice(0, 6).map(deckTileHtml).join('')}</div>`
            : '<div class="panel empty">Henüz deste yok. “+ Yeni deste” ile oluştur.</div>'}
        </section>
        ${sync.enabled && sync.user() ? '<section class="panel board" id="board"><div class="muted">Pano yükleniyor…</div></section>' : ''}
      </div>
      ${sync.enabled && sync.user() ? `<section class="panel activity" id="activity">
        <div class="act-head"><h3>${ic('news')} Destedekilerin son etkinlikleri</h3><span class="muted">son 7 gün</span></div>
        <div class="muted">Yükleniyor…</div>
      </section>` : ''}
    </div>`;
}

function jsonHelpModal() {
  openModal(`
    <h2>JSON formatı</h2>
    <div class="muted">Dosyayı pencereye sürükleyip bırakabilir ya da “İçe aktar” butonunu kullanabilirsin.
      Alan adları esnektir: <code>word</code>/<code>kelime</code>, <code>translation</code>/<code>turkish</code>,
      <code>sentence</code>/<code>example</code>, <code>synonyms</code>. Bunların dışındaki alanlar
      (ör. <code>article</code>, <code>plural</code>) kartın arkasında ek bilgi olarak gösterilir.
      Sadece kart dizisi (<code>[ {...}, {...} ]</code>) de kabul edilir.</div>
    <pre class="code">${esc(EXAMPLE_JSON)}</pre>
    <div class="modal-actions">
      <button type="button" data-close>Kapat</button>
      <button type="button" class="primary" data-act="import" data-close>JSON içe aktar</button>
    </div>`, { wide: true });
}

/* =========================================================== deste sayfası */

function openDeck(id) {
  leaveStudy();
  if (state.deckId !== id) { state.search = ''; state.selected.clear(); }
  state.deckId = id;
  state.view = 'deck';
  document.body.classList.remove('menu-open');
  renderSidebar();
  renderDeck();
}

function renderDeck() {
  const d = deckById(state.deckId);
  if (!d) return showHome();
  const st = store.getDeckStats(d.id);
  const editable = d.role !== 'viewer';
  const signedIn = !!sync.user();
  setTitle(d.name);
  main.innerHTML = `
    <div class="page">
      <header class="deck-head">
        <button class="icon-btn head-btn" data-act="home" title="Ana sayfaya dön (Esc)" aria-label="Ana sayfaya dön">${ICON.home}</button>
        <div class="deck-title">
          <h1>${esc(d.name)}</h1>
          <div class="sub">
            <span class="badge">${esc(langName(d.language))}</span>
            ${d.role !== 'owner' ? `<span class="badge role-badge">Ortak · ${ROLES[d.role]}</span>` : d.shared ? '<span class="badge role-badge">Paylaşılıyor</span>' : ''}
            <span>${d.total} kart · günde ${d.new_per_day} yeni · ${DIRECTIONS[d.direction] || ''}</span>
          </div>
        </div>
        <div class="menu-wrap">
          <button class="icon-btn head-btn" data-act="deck-menu" title="Deste işlemleri" aria-label="Deste işlemleri" aria-haspopup="menu">${ICON.gear}</button>
          <div class="menu-pop hidden" id="deck-menu" role="menu">
            <button role="menuitem" data-act="edit-deck">${ICON.sliders}<span>Deste ayarları</span></button>
            ${sync.enabled ? `<button role="menuitem" data-act="share">${ICON.usersMenu}<span>${d.role === 'owner' ? 'Paylaş' : 'Üyeler'}</span></button>` : ''}
            ${signedIn ? `<button role="menuitem" data-act="history">${ICON.history}<span>Değişiklik geçmişi</span></button>` : ''}
            <hr>
            ${editable ? `<button role="menuitem" data-act="import-into">${ICON.upload}<span>İçe aktar</span></button>` : ''}
            <button role="menuitem" data-act="export">${ICON.download}<span>Dışa aktar</span></button>
            <hr>
            <button role="menuitem" class="danger" data-act="delete-deck">${d.role === 'owner' ? ICON.trash : ICON.leave}<span>${d.role === 'owner' ? 'Desteyi sil' : 'Desteden ayrıl'}</span></button>
          </div>
        </div>
      </header>

      <section class="study-panel">
        <div class="due-grid">
          <div class="due new"><b>${d.new}</b><span>Yeni</span></div>
          <div class="due learn"><b>${d.learn}</b><span>Öğreniliyor</span></div>
          <div class="due review"><b>${d.review}</b><span>Tekrar</span></div>
        </div>
        <div class="grow"></div>
        <button class="primary big" data-act="study">Çalışmaya başla <kbd>Enter</kbd></button>
        <div class="mini-stats">
          <span>Bugün: <b>${st.today}</b> cevap${st.today ? ` · <b>%${st.today_correct}</b> doğru` : ''}</span>
          <span>Yeni: <b>${st.new}</b></span>
          <span>Öğreniliyor: <b>${st.learning}</b></span>
          <span>Genç: <b>${st.young}</b></span>
          <span>Olgun (21+ gün): <b>${st.mature}</b></span>
        </div>
      </section>

      <section>
        <div class="cards-toolbar">
          <input id="card-search" type="search" placeholder="Kartlarda ara…" value="${esc(state.search)}">
          ${editable && sync.enabled ? `<button class="ai-btn" data-act="ai-bulk" title="Kelime listesinden yapay zekâyla kart oluştur">${ic('sparkles')} Listeden ekle</button>` : ''}
          ${editable ? '<button class="primary" data-act="add-card">+ Kart ekle <kbd>N</kbd></button>' : ''}
        </div>
        <div id="bulk"></div>
        <div id="card-table"></div>
      </section>
    </div>`;
  let t;
  $('#card-search').addEventListener('input', (e) => {
    clearTimeout(t);
    t = setTimeout(() => { state.search = e.target.value; loadCards(); }, 120);
  });
  loadCards();
}

function stateBadge(c) {
  if (c.state === 0) return '<span class="st new">Yeni</span>';
  if (c.state === 1 || c.state === 3) return '<span class="st learn">Öğreniliyor</span>';
  const diff = c.due - nowSec();
  const label = diff <= 0 ? 'Bugün' : (diff < 86400 ? 'Yarın' : `${Math.ceil(diff / 86400)} gün sonra`);
  return `<span class="st review" title="Aralık: ${c.ivl} gün · ${c.reps} tekrar · ${c.lapses} unutma">${label}</span>`;
}

function loadCards() {
  const deckId = state.deckId;
  const res = store.listCards(deckId, state.search, 1000, { newestFirst: true });
  state.cards = new Map(res.cards.map((c) => [c.id, c]));
  for (const id of [...state.selected]) if (!state.cards.has(id)) state.selected.delete(id);
  const box = $('#card-table');
  if (!box) return;
  if (!res.cards.length) {
    box.innerHTML = `<div class="table-wrap"><div class="empty">${state.search
      ? 'Aramayla eşleşen kart yok.'
      : 'Bu deste boş. “+ Kart ekle” ile kart ekle ya da bir JSON dosyası içe aktar.'}</div></div>`;
  } else {
    box.innerHTML = `
      <div class="table-wrap">
        <table class="cards">
          <thead><tr>
            <th class="chk"><input type="checkbox" id="chk-all" title="Tümünü seç" aria-label="Tümünü seç"></th>
            <th>Kelime</th><th>Türkçesi</th><th class="c-syn">Eş anlamlılar</th><th class="c-state">Durum</th>
          </tr></thead>
          <tbody>${res.cards.map((c) => `
            <tr data-card="${c.id}" class="${state.selected.has(c.id) ? 'sel' : ''}">
              <td class="chk"><input type="checkbox" data-chk="${c.id}" aria-label="Seç: ${esc(c.word)}" ${state.selected.has(c.id) ? 'checked' : ''}></td>
              <td class="w" title="${esc(c.word)}">${esc(c.word)}</td>
              <td title="${esc(c.translation)}">${!c.translation && aiPending.has(c.id) ? `<span class="ai-pending">${ic('sparkles')} hazırlanıyor…</span>` : esc(c.translation)}</td>
              <td class="muted c-syn">${esc(c.synonyms.join(', '))}</td>
              <td class="c-state">${stateBadge(c)}</td>
            </tr>`).join('')}
          </tbody>
        </table>
        ${res.total > res.cards.length ? `<div class="table-note">${res.total} karttan ilk ${res.cards.length} tanesi gösteriliyor. Daraltmak için arama kullan.</div>` : ''}
      </div>`;
  }
  renderBulk();
}

function renderBulk() {
  const box = $('#bulk');
  if (!box) return;
  const n = state.selected.size;
  const all = $('#chk-all');
  if (all) {
    all.checked = n > 0 && n === state.cards.size;
    all.indeterminate = n > 0 && n < state.cards.size;
  }
  if (!n) { box.innerHTML = ''; return; }
  const editable = store.canEdit(state.deckId);
  const others = state.decks.filter((d) => d.id !== state.deckId && d.role !== 'viewer');
  box.innerHTML = `
    <div class="bulk">
      <span class="sel-n">${n} kart seçili</span>
      <button class="ghost" data-act="bulk-reset" title="Çalışma ilerlemesini sıfırla, yeni kart yap">Sıfırla</button>
      ${others.length ? '<button class="ghost" data-act="bulk-copy" title="Seçili kartları başka destelere kopyala">Destelere kopyala…</button>' : ''}
      ${editable ? '<button class="danger-ghost" data-act="bulk-delete">Sil</button>' : ''}
      <span style="flex:1"></span>
      <button class="ghost" data-act="bulk-clear">Seçimi kaldır</button>
    </div>`;
}

/** Kartları bir ya da birden çok desteye kopyalar (isteğe bağlı: bu desteden kaldır = taşı). */
function copyCardsModal(ids, after) {
  const targets = state.decks.filter((d) => d.id !== state.deckId && d.role !== 'viewer');
  if (!targets.length) { toast('Kopyalanacak başka bir deste yok. Önce yeni bir deste oluştur.', 'info'); return; }
  const canRemove = store.canEdit(state.deckId);
  const label = ids.length === 1 ? `“${state.cards.get(ids[0])?.word || 'Kart'}”` : `${ids.length} kart`;
  const form = openModal(`
    <h2>${esc(label)} → başka destelere</h2>
    <p class="muted" style="font-size:13px">Kart bu destede kalır; seçtiğin her desteye bir kopyası eklenir.
      Kopyanın çalışma ilerlemesi yeni destede sıfırdan başlar. Hedefte aynı kelime varsa o deste atlanır.</p>
    <div class="task-choices">${targets.map((d) => `
      <label class="radio task-choice"><input type="checkbox" name="target" value="${d.id}">
        <span><b>${esc(d.name)}</b><small>${esc(langName(d.language))} · ${d.total} kart</small></span></label>`).join('')}
    </div>
    ${canRemove ? '<label class="radio" style="font-size:13px"><input type="checkbox" name="move"> Bu desteden kaldır (taşı)</label>' : ''}
    <div class="modal-actions">
      <button type="button" data-close>Vazgeç</button>
      <button type="submit" class="primary" id="copy-submit">Kopyala</button>
    </div>`, {
    onSubmit: (f) => {
      const tids = [...f.querySelectorAll('[name=target]:checked')].map((x) => x.value);
      if (!tids.length) { toast('En az bir deste seç.', 'info'); return false; }
      const move = !!f.move?.checked;
      const r = store.copyCards(ids, tids);
      if (move) store.deleteCards(ids);
      const where = tids.length === 1 ? `“${deckById(tids[0])?.name}” destesine` : `${tids.length} desteye`;
      toast(`${r.copied} kopya ${where} eklendi${move ? ', kartlar bu desteden kaldırıldı' : ''}${r.skipped ? ` (${r.skipped} tanesi hedefte zaten vardı)` : ''}.`, 'success', 5000);
      state.selected.clear();
      refreshDecks();
      if (state.view === 'deck') renderDeck(); // çalışma ekranından açıldıysa çalışmayı bölme
      after?.();
    },
  });
  form.move?.addEventListener('change', () => { $('#copy-submit', form).textContent = form.move.checked ? 'Taşı' : 'Kopyala'; });
}

/* =========================================================== formlar */

function deckForm(deck) {
  const d = deck || { name: '', language: 'en', new_per_day: 20, direction: 'front', role: 'owner' };
  const lockMeta = d.role !== 'owner';
  openModal(`
    <h2>${deck ? 'Deste ayarları' : 'Yeni deste'}</h2>
    <label>Ad<input name="name" value="${esc(d.name)}" placeholder="ör. IELTS Academic, Goethe B1" ${lockMeta ? 'disabled' : 'autofocus'}></label>
    <div class="row2">
      <label>Dil<select name="language" ${lockMeta ? 'disabled' : ''}>${langOptions(d.language)}</select></label>
      <label>Günlük yeni kart<input name="new_per_day" type="number" inputmode="numeric" min="0" max="9999" value="${d.new_per_day}"></label>
    </div>
    <label>Kart yönü<select name="direction">${dirOptions(d.direction)}</select></label>
    ${lockMeta ? '<p class="muted" style="font-size:12.5px">Adı ve dili sadece deste sahibi değiştirebilir. Günlük yeni kart sayısı ve kart yönü sana özeldir.</p>' : ''}
    <div class="modal-actions">
      <button type="button" data-close>Vazgeç</button>
      <button type="submit" class="primary">${deck ? 'Kaydet' : 'Oluştur'}</button>
    </div>`, {
    onSubmit: (f) => {
      const data = Object.fromEntries(new FormData(f));
      if (!lockMeta && !data.name.trim()) { toast('Deste adı boş olamaz.', 'error'); return false; }
      const saved = deck ? store.updateDeck(deck.id, data) : store.createDeck(data);
      refreshDecks();
      openDeck(saved.id);
    },
  });
}

const parseExtra = (text) => Object.fromEntries((text || '').split('\n')
  .map((l) => l.split(/:(.*)/s).map((s) => s.trim()))
  .filter(([k, v]) => k && v));

function cardForm(card, deckId, after) {
  const readOnly = !store.canEdit(deckId);
  const c = card || { word: '', translation: '', sentence: '', synonyms: [], notes: '', extra: {} };
  const extraText = extraToText(c.extra);
  const dis = readOnly ? 'disabled' : '';
  const form = openModal(`
    <h2>${readOnly ? 'Kart' : card ? 'Kartı düzenle' : 'Yeni kart'}</h2>
    <div class="row2">
      <label>Kelime<input name="word" value="${esc(c.word)}" autofocus ${dis}></label>
      <label>Türkçesi<input name="translation" value="${esc(c.translation)}" ${dis}></label>
    </div>
    ${!readOnly && sync.enabled ? `<div class="ai-row">
      <button type="button" class="ai-btn" data-ai>${ic('sparkles')} Yapay zekâ ile doldur</button>
      <span class="muted">${card ? 'Boş alanları doldurur; hepsi doluysa yeniden üretir.' : 'Kelimeyi yaz, Tab’a bas: gerisi kendiliğinden dolar.'}</span>
    </div>` : ''}
    <label>Örnek cümle<textarea name="sentence" rows="2" ${dis}>${esc(c.sentence)}</textarea></label>
    <label>Eş anlamlılar <small>virgülle ayır</small><input name="synonyms" value="${esc(c.synonyms.join(', '))}" ${dis}></label>
    <label>Not<textarea name="notes" rows="2" ${dis}>${esc(c.notes)}</textarea></label>
    <details ${extraText ? 'open' : ''}>
      <summary>Ek alanlar</summary>
      <textarea name="extra" rows="3" placeholder="artikel: der&#10;plural: die Hunde" ${dis}>${esc(extraText)}</textarea>
    </details>
    ${readOnly ? '<p class="muted" style="font-size:12.5px">Bu destede sadece görüntüleme yetkin var.</p>' : ''}
    <div class="modal-actions">
      ${card && !readOnly ? '<button type="button" class="danger-ghost" data-act-modal="delete">Sil</button>' : ''}
      ${card && state.decks.some((d) => d.id !== deckId && d.role !== 'viewer') ? '<button type="button" class="ghost" data-act-modal="copy">Destelere kopyala…</button>' : ''}
      ${card ? '<span class="spacer"></span>' : ''}
      <button type="button" data-close>${readOnly ? 'Kapat' : 'Vazgeç'}</button>
      ${readOnly ? '' : `<button type="submit" class="primary">${card ? 'Kaydet' : 'Ekle'} <kbd>Ctrl+Enter</kbd></button>`}
    </div>`, {
    wide: true,
    onSubmit: async (f) => {
      if (readOnly) return;
      const fd = Object.fromEntries(new FormData(f));
      const data = {
        id: card?.id, deck_id: deckId,
        word: fd.word.trim(), translation: fd.translation.trim(), sentence: fd.sentence.trim(),
        synonyms: fd.synonyms.split(/[,;]/).map((s) => s.trim()).filter(Boolean),
        notes: fd.notes.trim(), extra: parseExtra(fd.extra),
      };
      if (!data.word) { toast('Kelime boş olamaz.', 'error'); return false; }
      const saved = store.saveCard(data);
      await after?.(saved);
      if (!card) {
        // Yeni kart: form açık kalsın, art arda ekleme yapılabilsin
        toast(`“${saved.word}” eklendi.`, 'success', 1800);
        f.reset();
        $('details', f).open = false;
        $('[name=word]', f).focus();
        return false;
      }
    },
  });
  const aiBtn = $('[data-ai]', form);
  if (aiBtn) {
    aiBtn.addEventListener('click', () => aiFillForm(form, deckId, !card, false));
    // Yeni kartta kelime yazılıp alandan çıkılınca (Tab) ve henüz anlam yazılmadıysa otomatik doldur
    if (!card) {
      $('[name=word]', form).addEventListener('change', () => {
        if (!$('[name=translation]', form).value.trim() && sync.user()) aiFillForm(form, deckId, true, true);
      });
    }
  }
  $('[data-act-modal=copy]', form)?.addEventListener('click', () => copyCardsModal([card.id]));
  $('[data-act-modal=delete]', form)?.addEventListener('click', async () => {
    if (!(await confirmBox(`“${c.word}” kartı silinecek.`, { ok: 'Sil', danger: true }))) return cardForm(card, deckId, after);
    await guard(async () => {
      store.deleteCards([card.id]);
      toast('Kart silindi.');
      await after?.(null);
    });
  });
}

/* =========================================================== yapay zekâ */

const coreWord = (w) => w.trim().toLocaleLowerCase().replace(/^(der|die|das|the|to|a|an|sich)\s+/, '');

/** Kart penceresindeki alanları yapay zekâyla doldurur. */
async function aiFillForm(form, deckId, isNew, auto) {
  const wordInput = $('[name=word]', form);
  const btn = $('[data-ai]', form);
  const word = wordInput.value.trim();
  if (!word) { if (!auto) toast('Önce kelimeyi yaz.', 'info'); return; }
  if (!sync.user()) { toast('Yapay zekâ ile doldurmak için giriş yapman gerekiyor.', 'info'); return; }
  if (btn.disabled) return;
  const label = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = `${ic('sparkles')} Hazırlanıyor…`;
  form.classList.add('ai-busy');
  try {
    const [c] = await sync.aiCards([word], deckById(deckId)?.language || 'en');
    if (!c) throw new Error('Yapay zekâ bu kelime için kart üretemedi.');
    // Beklerken pencere kapandıysa ya da kelime değiştiyse sonucu kullanma
    if (!form.isConnected || wordInput.value.trim() !== word) return;
    const fields = { translation: c.translation, sentence: c.sentence, synonyms: c.synonyms.join(', '), extra: extraToText(c.extra) };
    const empty = Object.keys(fields).filter((k) => !$(`[name=${k}]`, form).value.trim());
    for (const k of (empty.length ? empty : Object.keys(fields))) {
      if (fields[k]) $(`[name=${k}]`, form).value = fields[k];
    }
    if (fields.extra) $('details', form).open = true;
    // Temel hâl (ör. Gebäude → das Gebäude, went → go) yeni kartta kelimenin yerine geçer
    if (isNew && c.word && c.word !== word) {
      wordInput.value = c.word;
      if (coreWord(c.word) !== coreWord(word)) toast(`Kelime “${c.word}” olarak düzeltildi.`, 'info', 3500);
    }
  } catch (e) {
    toast(e.message, 'error', 6000);
  } finally {
    btn.disabled = false;
    btn.innerHTML = label;
    form.classList.remove('ai-busy');
  }
}

// "Listeden ekle" kutusundaki örnekler, destenin diline göre
const AI_EXAMPLES = {
  en: ['abandon', 'mitigate', 'ubiquitous'],
  de: ['die Wohnung', 'sich bewerben', 'allerdings'],
  fr: ['le logement', 'néanmoins', 'se souvenir'],
  es: ['la vivienda', 'sin embargo', 'aprovechar'],
  it: ["l'abitazione", 'tuttavia', 'approfittare'],
  nl: ['de woning', 'echter', 'solliciteren'],
  pt: ['a moradia', 'no entanto', 'aproveitar'],
  ru: ['квартира', 'однако', 'стремиться'],
  tr: ['ev', 'ancak', 'başvurmak'],
};

/* Kelime listesinden kart oluşturma: kelimeler hemen eklenir, anlamlar arkada hazırlanıp kartlara yazılır. */

const aiPending = new Set(); // anlamı yapay zekâdan beklenen kart id'leri
const aiQueue = [];          // { deckId, language, items: [{ id, word }] }
let aiRunning = false;

function aiBulkModal(deck) {
  if (!sync.user()) {
    toast('Yapay zekâ için önce giriş yapmalısın.', 'info');
    return authModal();
  }
  const MAX = 100;
  const form = openModal(`
    <h2>${ic('sparkles')} Kelime listesinden kart oluştur</h2>
    <p class="muted" style="font-size:13px">Kelimeleri alt alta ya da virgülle ayırarak yaz. Kelimeler hemen desteye eklenir;
      yapay zekâ Türkçe anlam, ${esc(langName(deck.language))} örnek cümle ve eş anlamlıları arkada hazırlayıp kartlara yazar.
      Beklemene gerek yok.</p>
    <label>Kelimeler <small>en fazla ${MAX}</small><textarea name="words" rows="3" class="autogrow"
      placeholder="${esc((AI_EXAMPLES[deck.language] || AI_EXAMPLES.en).join('\n'))}" autofocus></textarea></label>
    <div class="modal-actions">
      <button type="button" data-close>Vazgeç</button>
      <button type="submit" class="primary">Ekle</button>
    </div>`, {
    onSubmit: (f) => {
      const words = [...new Map(f.words.value.split(/[\n,;]+/).map((w) => w.trim()).filter(Boolean)
        .map((w) => [store.wordKey(w), w])).values()];
      if (!words.length) { toast('En az bir kelime yaz.', 'info'); return false; }
      if (words.length > MAX) { toast(`Bir seferde en fazla ${MAX} kelime.`, 'error'); return false; }
      if (!addWordsToDeck(deck, words)) return false;
    },
  });
  // Kutu küçük başlar, yazdıkça büyür (en fazla ~10 satır)
  const box = form.words;
  box.addEventListener('input', () => {
    box.style.height = 'auto';
    box.style.height = `${Math.min(box.scrollHeight + 2, 240)}px`;
  });
  return form;
}

/**
 * Kelimeleri desteye hemen ekler; anlam, örnek cümle ve eş anlamlılar arkada yapay zekâyla doldurulur.
 * Destede zaten olanlar atlanır. Eklenen kelime sayısını döndürür.
 */
function addWordsToDeck(deck, words) {
  const existing = new Set(store.listCards(deck.id, '', Infinity).cards.map((c) => store.wordKey(c.word)));
  const fresh = words.filter((w) => !existing.has(store.wordKey(w)));
  const skipped = words.length - fresh.length;
  if (!fresh.length) { toast(words.length > 1 ? 'Bu kelimelerin hepsi destede zaten var.' : `“${words[0]}” bu destede zaten var.`, 'info'); return 0; }
  store.importCards({ deck_id: deck.id }, fresh.map((word) => ({ word })));
  const byKey = new Map(store.listCards(deck.id, '', Infinity).cards.map((c) => [store.wordKey(c.word), c.id]));
  const items = fresh.map((word) => ({ id: byKey.get(store.wordKey(word)), word })).filter((x) => x.id);
  const ai = !!sync.user();
  if (ai) {
    items.forEach((x) => aiPending.add(x.id));
    for (let i = 0; i < items.length; i += 10) aiQueue.push({ deckId: deck.id, language: deck.language, items: items.slice(i, i + 10) });
  }
  toast(`${items.length === 1 ? `“${items[0].word}”` : `${items.length} kelime`} “${deck.name}” destesine eklendi${skipped ? ` (${skipped} tanesi zaten vardı)` : ''}.${ai ? ' Anlamı arkada hazırlanıyor…' : ''}`, 'success', 4000);
  refreshDecks();
  if (state.view === 'deck' && state.deckId === deck.id) loadCards();
  if (ai) runAiQueue();
  return items.length;
}

/** Kuyruktaki kelime gruplarını sırayla yapay zekâya gönderir; gelen içerik kartlara yazılır. */
async function runAiQueue() {
  if (aiRunning) return;
  aiRunning = true;
  let filled = 0;
  let failed = 0;
  let lastError = '';
  try {
    while (aiQueue.length) {
      const job = aiQueue.shift();
      let cards = [];
      try {
        cards = await sync.aiCards(job.items.map((x) => x.word), job.language);
      } catch (e) {
        lastError = e.message.replace(/[.\s]+$/, '');
      }
      // Model kelimeyi biraz farklı yazabilir (ör. Almancada artikel ekler): önce kelimeyle, olmazsa sırayla eşleştir
      const byKey = new Map(cards.map((c) => [store.wordKey(c.word || ''), c]));
      job.items.forEach((x, i) => {
        const c = byKey.get(store.wordKey(x.word)) || cards[i];
        aiPending.delete(x.id);
        if (!c) { failed++; return; }
        try { store.fillCard(x.id, c); filled++; } catch { failed++; }
      });
      refreshDecks();
      if (state.view === 'deck' && state.deckId === job.deckId && !modalOpen()) loadCards();
    }
  } finally {
    aiRunning = false;
  }
  if (failed) toast(`${failed} kelimenin anlamı hazırlanamadı${lastError ? `: ${lastError}` : ''}. Karta tıklayıp ✨ ile tekrar deneyebilirsin.`, 'error', 7000);
  else if (filled) toast(`${filled} kelimenin anlamı hazır.`, 'success', 2500);
}

/* =========================================================== paylaşım ve geçmiş */

async function shareModal(deck) {
  if (!sync.user()) {
    toast('Paylaşmak için önce giriş yapmalısın.', 'info');
    return authModal();
  }
  const isOwner = deck.role === 'owner';
  if (isOwner && !deck.share_code) {
    await sync.syncNow();
    refreshDecks();
    deck = deckById(deck.id) || deck;
    if (!deck.share_code) { toast('Deste henüz sunucuya yüklenemedi. İnternet bağlantını kontrol et.', 'error'); return; }
  }
  const form = openModal(`
    <h2>${isOwner ? 'Desteyi paylaş' : 'Deste üyeleri'}</h2>
    ${isOwner ? `
      <p class="muted" style="font-size:13px">Bu kodu verdiğin kişi “Kodla katıl” diyerek desteye katılır.
        Kartlar herkes için ortaktır, herkesin çalışma ilerlemesi ayrıdır.</p>
      <div class="share-code"><code>${esc(deck.share_code)}</code>
        <button type="button" data-copy>Kopyala</button>
        <button type="button" class="ghost" data-regen title="Eski kod geçersiz olur">Yenile</button></div>` : ''}
    <h3 style="font-size:14px;margin-top:4px">Üyeler</h3>
    <ul class="member-list" id="members"><li class="muted">Yükleniyor…</li></ul>
    ${isOwner ? '<p class="muted" style="font-size:12.5px">Yeni katılanlar görüntüleyici olarak başlar. Düzenleme yetkisi verdiğin kişiler kart ekleyip düzenleyebilir.</p>' : ''}
    <div class="modal-actions"><button type="button" data-close>Kapat</button></div>`, { wide: true });

  const renderMembers = async () => {
    const list = await sync.fetchMembers(deck.id);
    const me = sync.user().id;
    $('#members', form).innerHTML = list.map((m) => {
      const name = m.profiles?.display_name || 'Kullanıcı';
      const role = isOwner && m.role !== 'owner'
        ? `<select data-role="${m.user_id}" aria-label="${esc(name)} rolü">${['editor', 'viewer'].map((r) => `<option value="${r}" ${r === m.role ? 'selected' : ''}>${ROLES[r]}</option>`).join('')}</select>
           <button type="button" class="icon-btn small" data-remove="${m.user_id}" title="Desteden çıkar" aria-label="${esc(name)} kişisini desteden çıkar">${ic('x')}</button>`
        : `<span class="muted" style="font-size:13px">${ROLES[m.role]}</span>`;
      return `<li><span class="avatar">${esc(name.charAt(0).toLocaleUpperCase('tr'))}</span>
        <span class="m-name">${esc(name)}${m.user_id === me ? ' <span class="muted">(sen)</span>' : ''}</span>${role}</li>`;
    }).join('');
  };
  await guard(renderMembers);

  $('[data-copy]', form)?.addEventListener('click', () => guard(async () => {
    await navigator.clipboard.writeText(deck.share_code);
    toast('Kod kopyalandı.', 'success', 1500);
  }));
  $('[data-regen]', form)?.addEventListener('click', () => guard(async () => {
    const code = await sync.regenerateShareCode(deck.id);
    deck = { ...deck, share_code: code };
    $('.share-code code', form).textContent = code;
    refreshDecks();
    toast('Yeni kod oluşturuldu. Eski kod artık çalışmaz.', 'success');
  }));
  form.addEventListener('change', (e) => {
    const uid = e.target.dataset.role;
    if (uid) guard(async () => { await sync.setMemberRole(deck.id, uid, e.target.value); toast('Yetki güncellendi.', 'success', 1500); });
  });
  form.addEventListener('click', (e) => {
    const uid = e.target.closest('[data-remove]')?.dataset.remove;
    if (!uid) return;
    guard(async () => {
      const code = await sync.removeMember(deck.id, uid);
      refreshDecks();
      deck = { ...deck, share_code: code || deckById(deck.id)?.share_code || deck.share_code };
      $('.share-code code', form).textContent = deck.share_code;
      await renderMembers();
      toast('Üye çıkarıldı. Paylaşım kodu da yenilendi; eski kod artık çalışmaz.', 'success', 5000);
    });
  });
}

const FIELD_LABELS = {
  word: 'Kelime', translation: 'Türkçesi', sentence: 'Örnek cümle', synonyms: 'Eş anlamlılar',
  notes: 'Not', extra: 'Ek alanlar', name: 'Ad', language: 'Dil', role: 'Yetki',
};

function diffValue(field, v) {
  if (v === null || v === undefined || v === '') return '—';
  if (field === 'role') return ROLES[v] || v;
  if (field === 'language') return langName(v);
  if (Array.isArray(v)) return v.join(', ') || '—';
  if (typeof v === 'object') return Object.entries(v).map(([k, x]) => `${k}: ${x}`).join(', ') || '—';
  return String(v);
}

function describeChange(ch, count = 1) {
  const w = `“${esc(ch.summary)}”`;
  const actor = ch.profiles?.display_name || 'Biri';
  switch (`${ch.entity}:${ch.action}`) {
    case 'deck:create': return 'desteyi oluşturdu';
    case 'deck:update': return 'deste bilgilerini değiştirdi';
    case 'deck:delete': return 'desteyi sildi';
    case 'card:create': return count > 1 ? `<b>${count}</b> kart ekledi` : `${w} kartını ekledi`;
    case 'card:update': return `${w} kartını düzenledi`;
    case 'card:delete': return count > 1 ? `<b>${count}</b> kart sildi` : `${w} kartını sildi`;
    case 'card:restore': return `${w} kartını geri getirdi`;
    case 'card:move_in': return `${w} kartını bu desteye taşıdı`;
    case 'card:move_out': return `${w} kartını başka bir desteye taşıdı`;
    case 'member:join': return actor === ch.summary ? 'desteye katıldı' : `${esc(ch.summary)} desteye katıldı`;
    case 'member:leave': return actor === ch.summary ? 'desteden ayrıldı' : `<b>${esc(ch.summary)}</b> kişisini desteden çıkardı`;
    case 'member:role': return `<b>${esc(ch.summary)}</b> kişisinin yetkisini değiştirdi`;
    default: return `${esc(ch.action)} (${esc(ch.entity)})`;
  }
}

// Aynı kişinin aynı cihazdan art arda yaptığı toplu ekleme/silmeleri tek satırda topla.
function groupChanges(rows) {
  const out = [];
  for (const r of rows) {
    const last = out[out.length - 1];
    const bulk = r.entity === 'card' && (r.action === 'create' || r.action === 'delete');
    if (bulk && last && last.entity === r.entity && last.action === r.action && last.user_id === r.user_id
      && last.device === r.device && Math.abs(new Date(last.at) - new Date(r.at)) < 5 * 60_000) {
      last.count++;
      if (last.words.length < 6) last.words.push(r.summary);
      continue;
    }
    out.push({ ...r, count: 1, words: [r.summary] });
  }
  return out;
}

async function historyModal(deck) {
  const form = openModal(`
    <h2>Değişiklik geçmişi</h2>
    <p class="muted" style="font-size:13px">${esc(deck.name)} destesinde kim, hangi cihazdan, neyi değiştirdi.</p>
    <div class="history" id="history"><div class="muted">Yükleniyor…</div></div>
    <div class="modal-actions"><button type="button" data-close>Kapat</button></div>`, { wide: true });
  try {
    await sync.syncNow();
    const rows = groupChanges(await sync.fetchHistory(deck.id));
    let day = '';
    $('#history', form).innerHTML = rows.length ? rows.map((ch) => {
      const d = new Date(ch.at);
      const dayLabel = d.toLocaleDateString('tr-TR', { weekday: 'long', day: 'numeric', month: 'long' });
      const head = dayLabel !== day ? `<div class="day">${esc(dayLabel)}</div>` : '';
      day = dayLabel;
      const name = ch.profiles?.display_name || 'Silinmiş kullanıcı';
      const diff = ch.diff ? Object.entries(ch.diff).map(([f, [a, b]]) => `<div class="h-diff">${esc(FIELD_LABELS[f] || f)}: <del>${esc(diffValue(f, a))}</del> → <ins>${esc(diffValue(f, b))}</ins></div>`).join('') : '';
      const words = ch.count > 1 ? `<div class="h-diff">${ch.words.map(esc).join(', ')}${ch.count > ch.words.length ? '…' : ''}</div>` : '';
      return `${head}<div class="h-item">
        <span class="avatar">${esc(name.charAt(0).toLocaleUpperCase('tr'))}</span>
        <div class="h-who"><b>${esc(name)}</b>${ch.device ? ` · ${esc(ch.device)}` : ''} · ${d.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })}</div>
        <div class="h-what">${describeChange(ch, ch.count)}</div>
        <div>${diff}${words}</div>
      </div>`;
    }).join('') : '<div class="muted">Henüz kayıtlı bir değişiklik yok.</div>';
  } catch (e) {
    $('#history', form).innerHTML = `<div class="muted">Geçmiş yüklenemedi: ${esc(e.message)}</div>`;
  }
}

function joinModal() {
  if (!sync.user()) {
    toast('Bir desteye katılmak için önce giriş yapmalısın.', 'info');
    return authModal();
  }
  openModal(`
    <h2>Kodla desteye katıl</h2>
    <p class="muted" style="font-size:13px">Deste sahibinden aldığın paylaşım kodunu gir.</p>
    <label>Paylaşım kodu<input name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="16"
      style="font:600 20px ui-monospace,Consolas,monospace;letter-spacing:.1em;text-transform:uppercase" autofocus></label>
    <div class="modal-actions">
      <button type="button" data-close>Vazgeç</button>
      <button type="submit" class="primary">Katıl</button>
    </div>`, {
    onSubmit: async (f) => {
      const code = $('[name=code]', f).value.trim();
      if (!code) return false;
      const deckId = await sync.joinDeck(code);
      refreshDecks();
      const d = deckById(deckId);
      toast(d ? `“${d.name}” destesine katıldın.` : 'Desteye katıldın.', 'success');
      if (d) openDeck(deckId);
    },
  });
}

/* =========================================================== içe / dışa aktarma */

async function download(filename, obj) {
  const text = typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2);
  if (NativeFS && NativeShare) {
    // Android: dosyayı geçici klasöre yaz, paylaş menüsüyle kaydet/gönder (Drive, Dosyalar, WhatsApp...)
    const { uri } = await NativeFS.writeFile({ path: filename, data: text, directory: 'CACHE', encoding: 'utf8' });
    try {
      await NativeShare.share({ title: filename, files: [uri], dialogTitle: 'Dosyayı kaydet ya da gönder' });
    } catch (e) {
      if (!/cancel/i.test(e?.message || '')) throw e;
    }
    return;
  }
  const blob = new Blob([text], { type: filename.endsWith('.txt') ? 'text/plain;charset=utf-8' : 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

function pickFile() {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    // Android'in dosya seçicisi .json uzantısını tanımayabiliyor; orada filtreleme yapma
    if (!isNative) input.accept = '.json,application/json,text/plain';
    input.onchange = async () => {
      const f = input.files[0];
      resolve(f ? { name: f.name, text: await f.text() } : null);
    };
    input.click();
  });
}

function normLang(v) {
  if (!v) return '';
  const s = String(v).trim().toLowerCase();
  return LANG_WORDS[s] || s.split(/[-_]/)[0].slice(0, 12);
}

function guessLang(cards) {
  const words = cards.slice(0, 40).map((c) => {
    if (!c || typeof c !== 'object') return '';
    const k = Object.keys(c).find((x) => ['word', 'term', 'front', 'kelime', 'wort'].includes(x.toLowerCase()));
    return k ? String(c[k]) : '';
  });
  const de = words.filter((w) => /[äöüß]/i.test(w) || /^(der|die|das)\s/i.test(w)).length;
  return de >= Math.max(1, words.length * 0.15) ? 'de' : 'en';
}

function parseImport(text, filename) {
  let data;
  try { data = JSON.parse(text.replace(/^﻿/, '')); } catch (e) { throw new Error(`JSON okunamadı: ${e.message}`); }
  const base = filename.replace(/\.[^.]+$/, '');
  const pick = (o, ...keys) => {
    for (const k of keys) {
      const hit = Object.keys(o).find((x) => x.toLowerCase() === k);
      if (hit !== undefined) return o[hit];
    }
  };
  const one = (o, fallback) => {
    if (Array.isArray(o)) return { name: fallback, language: guessLang(o), cards: o };
    if (!o || typeof o !== 'object') return null;
    const cards = pick(o, 'cards', 'words', 'kartlar', 'kelimeler', 'items', 'vocabulary');
    if (!Array.isArray(cards)) return null;
    return {
      name: String(pick(o, 'deck', 'name', 'deste', 'title', 'klasör', 'klasor') || fallback),
      language: normLang(pick(o, 'language', 'lang', 'dil')) || guessLang(cards),
      new_per_day: o.new_per_day, direction: o.direction,
      cards,
    };
  };
  let decks = [];
  const multi = data && !Array.isArray(data) && typeof data === 'object' ? pick(data, 'decks', 'desteler') : null;
  if (Array.isArray(multi)) decks = multi.map((d, i) => one(d, `${base} ${i + 1}`)).filter(Boolean);
  else { const d = one(data, base); if (d) decks = [d]; }
  // { "abandon": { "translation": ... }, ... } biçimi
  if (!decks.length && data && typeof data === 'object' && !Array.isArray(data)) {
    const entries = Object.entries(data);
    if (entries.length && entries.every(([, v]) => v && typeof v === 'object' && !Array.isArray(v))) {
      const cards = entries.map(([k, v]) => ({ word: k, ...v }));
      decks = [{ name: base, language: guessLang(cards), cards }];
    }
  }
  if (!decks.length) throw new Error('Dosyada kart listesi bulunamadı. Örnek format için ana sayfaya bak.');
  return { decks, backup: data?.format === 'kelime-backup' };
}

function sampleOf(cards) {
  const c = cards.find((x) => x && typeof x === 'object');
  if (!c) return '';
  return Object.entries(c).filter(([k]) => k !== 'srs').slice(0, 4)
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`).join(' · ');
}

async function importFlow(presetDeckId) {
  const f = await pickFile();
  if (f) importText(f.name, f.text, presetDeckId);
}

function importText(filename, text, presetDeckId) {
  let parsed;
  try { parsed = parseImport(text, filename); } catch (e) { toast(e.message, 'error', 6000); return; }
  const { decks, backup } = parsed;
  const finish = (results) => {
    const sum = results.reduce((a, r) => ({ added: a.added + r.added, updated: a.updated + r.updated, skipped: a.skipped + r.skipped }), { added: 0, updated: 0, skipped: 0 });
    toast(`${sum.added} kart eklendi${sum.updated ? `, ${sum.updated} kart güncellendi` : ''}${sum.skipped ? `, ${sum.skipped} geçersiz kayıt atlandı` : ''}.`, 'success', 4500);
    refreshDecks();
    openDeck(results[results.length - 1].deck_id);
  };
  const findDeck = (name) => state.decks.find((d) => d.name.toLocaleLowerCase('tr') === name.toLocaleLowerCase('tr'));
  const targetOf = (d) => ({ name: d.name, language: d.language, new_per_day: d.new_per_day, direction: d.direction });

  if (decks.length > 1 || backup) {
    openModal(`
      <h2>${backup ? 'Yedeği geri yükle' : 'İçe aktar'}</h2>
      <p class="muted">${esc(filename)} içinde ${decks.length} deste bulundu. Aynı isimli deste varsa kartlar onun içine eklenir.
        ${backup ? 'Çalışma ilerlemesi de aktarılır (henüz çalışılmamış kartlar için).' : ''}</p>
      <ul class="import-list">${decks.map((d) => `
        <li><span><b>${esc(d.name)}</b> <span class="muted">· ${esc(langName(d.language))}</span></span>
        <span class="muted">${d.cards.length} kart · ${findDeck(d.name) ? 'mevcut desteye' : 'yeni deste'}</span></li>`).join('')}
      </ul>
      <div class="modal-actions">
        <button type="button" data-close>Vazgeç</button>
        <button type="submit" class="primary">İçe aktar</button>
      </div>`, {
      onSubmit: () => finish(decks.map((d) => store.importCards(targetOf(d), d.cards))),
    });
    return;
  }

  const d = decks[0];
  const editableDecks = state.decks.filter((x) => x.role !== 'viewer');
  const presetOk = presetDeckId && editableDecks.some((x) => x.id === presetDeckId);
  const match = presetOk ? deckById(presetDeckId) : findDeck(d.name);
  const useExisting = !!match && match.role !== 'viewer';
  const form = openModal(`
    <h2>İçe aktar</h2>
    <p class="muted">${esc(filename)} · <b>${d.cards.length}</b> kart bulundu.</p>
    ${d.cards.length ? `<div class="sample">${esc(sampleOf(d.cards))}</div>` : ''}
    <div class="import-option ${useExisting ? 'disabled' : ''}" data-opt="new">
      <label class="radio"><input type="radio" name="mode" value="new" ${useExisting ? '' : 'checked'}> Yeni deste oluştur</label>
      <div class="row2">
        <label>Ad<input name="name" value="${esc(d.name)}"></label>
        <label>Dil<select name="language">${langOptions(d.language)}</select></label>
      </div>
    </div>
    ${editableDecks.length ? `
    <div class="import-option ${useExisting ? '' : 'disabled'}" data-opt="existing">
      <label class="radio"><input type="radio" name="mode" value="existing" ${useExisting ? 'checked' : ''}> Mevcut desteye ekle</label>
      <select name="deck_id">${editableDecks.map((x) => `<option value="${x.id}" ${match && x.id === match.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>
    </div>` : ''}
    <p class="muted" style="font-size:12.5px">Destede zaten olan kelimelerin içeriği güncellenir, çalışma ilerlemesi korunur.</p>
    <div class="modal-actions">
      <button type="button" data-close>Vazgeç</button>
      <button type="submit" class="primary">İçe aktar</button>
    </div>`, {
    onSubmit: (f) => {
      const fd = Object.fromEntries(new FormData(f));
      const target = fd.mode === 'existing'
        ? { deck_id: fd.deck_id }
        : { name: fd.name.trim() || d.name, language: fd.language };
      finish([store.importCards(target, d.cards)]);
    },
  });
  $$('input[name=mode]', form).forEach((r) => r.addEventListener('change', () => {
    $$('.import-option', form).forEach((o) => o.classList.toggle('disabled', o.dataset.opt !== r.value));
  }));
}

/* =========================================================== çalışma */

function wordForms(word) {
  const w = word.trim();
  const forms = [w];
  const parts = w.split(/\s+/);
  if (parts.length > 1 && /^(der|die|das|ein|eine|the|to|a|an|le|la|les|l'|el|los|las|il|lo|sich)$/i.test(parts[0])) {
    forms.push(parts.slice(1).join(' '));
  }
  return forms.filter((f) => f.length > 1).sort((a, b) => b.length - a.length);
}

// Cümlede kelimeyi (ve çekimli hâlini: abandon → abandoned) bulup işaretler.
function markWord(sentence, word, repl) {
  const forms = wordForms(word);
  let html = esc(sentence);
  let hit = false;
  if (forms.length) {
    const re = new RegExp(`(?<![\\p{L}])(?:${forms.map((f) => reEsc(esc(f))).join('|')})\\p{L}*`, 'giu');
    html = html.replace(re, (m) => { hit = true; return repl(m); });
  }
  return { html: html.replace(/\n/g, '<br>'), hit };
}

// Ek alanların (JSON'dan ya da yapay zekâdan) kartta görünen adları
const EXTRA_LABELS = { type: 'Tür', plural: 'Çoğul', forms: 'Çekim', article: 'Artikel', gender: 'Cinsiyet', level: 'Seviye' };
// Düzenleme penceresinde de aynı Türkçe adlar
function extraToText(extra) {
  return Object.entries(extra || {}).map(([k, v]) => `${EXTRA_LABELS[k.toLowerCase()] || k}: ${v}`).join('\n');
}

function renderFaces(card, reverse, flipped) {
  const speakBtn = (act, small) => `<button type="button" class="icon-btn ${small ? 'small' : ''}" data-act="${act}" title="Seslendir${act === 'speak' ? ' (R)' : ''}" aria-label="Seslendir">${ICON.speaker}</button>`;
  const word = `<div class="word">${esc(card.word)}${speakBtn('speak')}</div>`;
  const sentence = card.sentence
    ? `<div class="sentence">${markWord(card.sentence, card.word, (m) => `<mark>${m}</mark>`).html} ${speakBtn('speak-sentence', true)}</div>` : '';
  const syn = card.synonyms.length
    ? `<div class="synonyms"><span class="label">Eş anlamlılar:</span>${card.synonyms.map((s) => `<span class="chip">${esc(s)}</span>`).join('')}</div>` : '';
  const notes = card.notes ? `<div class="notes">${esc(card.notes)}</div>` : '';
  const extraEntries = Object.entries(card.extra || {});
  const extra = extraEntries.length
    ? `<dl class="extra">${extraEntries.map(([k, v]) => `<dt>${esc(EXTRA_LABELS[k.toLowerCase()] || k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>` : '';

  let front;
  let back;
  if (!reverse) {
    front = word;
    back = (card.translation ? `<div class="translation">${esc(card.translation)}</div>` : '') + sentence + syn + notes + extra;
  } else {
    const blanked = card.sentence ? markWord(card.sentence, card.word, () => '<span class="blank">&nbsp;</span>') : null;
    front = `<div class="translation-big">${esc(card.translation || '—')}</div>`
      + (blanked?.hit ? `<div class="sentence hint">${blanked.html}</div>` : '');
    back = word + sentence + syn + notes + extra;
  }
  return `<div class="face front">${front}</div>${flipped ? `<div class="divider"></div><div class="face back">${back}</div>` : ''}`;
}

function leaveStudy() {
  leaveEssay();
  flushReading();
  if (state.study?.timer) clearTimeout(state.study.timer);
  state.study = null;
  stopSpeech();
}

function startStudy() {
  const res = store.nextCard(state.deckId);
  leaveStudy();
  state.view = 'study';
  renderSidebar();
  showStudyCard(res);
}

function showStudyCard(res) {
  const deck = deckById(state.deckId);
  if (state.study?.timer) clearTimeout(state.study.timer);
  const reverse = deck?.direction === 'back' || (deck?.direction === 'mixed' && Math.random() < 0.5);
  state.study = { res, flipped: false, reverse, busy: false, timer: null };
  renderStudy();
  if (res.card && !reverse && prefs.autoSpeak) speak(res.card.word, deck.language);
}

function renderStudy() {
  const s = state.study;
  const deck = deckById(state.deckId);
  const { res } = s;
  const card = res.card;
  const cur = card ? (card.state === 0 ? 'new' : card.state === 2 ? 'review' : 'learn') : '';
  const c = res.counts;
  let body;
  let bar = '';
  if (!card) {
    const left = res.next_due ? res.next_due - nowSec() : 0;
    body = `
      <div class="done">
        <div class="big-emoji ic-star">${ic('trophy')}</div>
        <h2>Bu deste için bugünlük bu kadar!</h2>
        <p class="muted">${res.next_due
          ? `Sıradaki öğrenme kartı yaklaşık ${Math.max(1, Math.round(left / 60))} dakika sonra hazır olacak; bu ekran açık kalırsa kendiliğinden gelir.`
          : 'Yarın yeni kartlar ve tekrarlar seni bekliyor.'}</p>
        <button class="primary" data-act="back-deck">Desteye dön <kbd>Esc</kbd></button>
      </div>`;
    if (res.next_due) {
      // öğrenme kartı "öne alma" penceresine (20 dk) girince otomatik yenile
      const wait = Math.max(5, left - 20 * 60 + 2) * 1000;
      s.timer = setTimeout(() => guard(() => {
        if (state.study === s) showStudyCard(store.nextCard(state.deckId));
      }), Math.min(wait, 2 ** 31 - 1));
    }
  } else {
    body = `<div class="card-stage"><div class="flash ${s.flipped ? '' : 'tappable'}" ${s.flipped ? '' : 'data-act="flip"'}>${renderFaces(card, s.reverse, s.flipped)}</div></div>`;
    bar = s.flipped
      ? `<div class="answer-bar">${[[1, 'Tekrar', 'again'], [2, 'Zor', 'hard'], [3, 'İyi', 'good'], [4, 'Kolay', 'easy']].map(([r, label, cls]) => `
          <button class="rate ${cls}" data-act="rate" data-r="${r}">
            <span class="ivl">${esc(res.previews[r])}</span><span>${label}</span><kbd>${r}</kbd>
          </button>`).join('')}</div>`
      : '<div class="answer-bar"><button class="primary big" data-act="flip">Cevabı göster <kbd>Space</kbd></button></div>';
  }
  main.innerHTML = `
    <div class="study">
      <div class="study-top">
        <button class="ghost" data-act="back-deck" title="Desteye dön (Esc)">${ICON.back} ${esc(deck?.name || '')}</button>
        <span class="spacer"></span>
        <div class="study-counts">
          <span class="n-new ${cur === 'new' ? 'cur' : ''}" title="Yeni">${c.new}</span>
          <span class="n-learn ${cur === 'learn' ? 'cur' : ''}" title="Öğreniliyor">${c.learn}</span>
          <span class="n-review ${cur === 'review' ? 'cur' : ''}" title="Tekrar">${c.review}</span>
        </div>
        <span class="spacer"></span>
        <button class="icon-btn" data-act="undo" title="Son cevabı geri al (Ctrl+Z)" aria-label="Son cevabı geri al">${ICON.undo}</button>
        ${card ? `<button class="icon-btn" data-act="edit-current" title="Kartı düzenle (E)" aria-label="Kartı düzenle">${ICON.edit}</button>` : ''}
      </div>
      ${body}
      ${bar}
      ${card ? '<div class="shortcuts">Space: çevir / İyi · 1–4: cevap · R: seslendir · E: düzenle · Ctrl+Z: geri al · Esc: çık</div>' : ''}
    </div>`;
}

function flip() {
  const s = state.study;
  if (!s?.res.card || s.flipped) return;
  s.flipped = true;
  renderStudy();
  if (s.reverse && prefs.autoSpeak) speak(s.res.card.word, deckById(state.deckId)?.language);
}

function rate(r) {
  const s = state.study;
  if (!s?.res.card || !s.flipped || s.busy) return;
  s.busy = true;
  guard(() => {
    const res = store.answer(s.res.card.id, r, state.deckId);
    if (state.study !== s) return;
    showStudyCard(res);
    refreshDecks();
  });
  s.busy = false;
}

function undo() {
  if (state.view !== 'study') return;
  guard(() => {
    const res = store.undo(state.deckId);
    showStudyCard(res);
    refreshDecks();
    toast('Son cevap geri alındı.', 'info', 1500);
  });
}

function editCurrent() {
  const s = state.study;
  if (!s?.res.card) return;
  cardForm(s.res.card, state.deckId, (saved) => {
    if (state.study !== s) return;
    if (!saved) { showStudyCard(store.nextCard(state.deckId)); refreshDecks(); return; }
    s.res.card = { ...s.res.card, ...saved };
    renderStudy();
  });
}

function backToDeck() {
  leaveStudy();
  refreshDecks();
  openDeck(state.deckId);
}

/* =========================================================== çalışma sayacı */

// Sayacın durumu cihazda tutulur; uygulama kapanıp açılsa da kaldığı yerden devam eder.
// Duvar saatine göre hesaplandığı için arka planda geçen süre de sayılır.
const TIMER_KEY = 'kelime.timer';
const TIMER_NOTIF_ID = 4242;
const TIMER_PRESETS = [15, 25, 45, 60, 90];
const timer = (() => {
  // mode: 'countdown' (geri sayım) ya da 'stopwatch' (kronometre, 0'dan yukarı sayar)
  // carried: gece yarısını geçen oturumda önceki güne kaydedilmiş kısım (ms); "Bugün" bundan sonrasını sayar
  const base = { status: 'idle', mode: 'countdown', planned: 25, startedAt: 0, runStart: 0, elapsed: 0, carried: 0 };
  try { return { ...base, ...JSON.parse(localStorage.getItem(TIMER_KEY)) }; } catch { return base; }
})();
const saveTimer = () => { try { localStorage.setItem(TIMER_KEY, JSON.stringify(timer)); } catch { /* yok say */ } };
const timerElapsed = () => timer.elapsed + (timer.status === 'running' ? Date.now() - timer.runStart : 0);
const timerRemaining = () => Math.max(0, timer.planned * 60_000 - timerElapsed());
const liveSec = () => (timer.status === 'idle' ? 0 : Math.floor(Math.max(0, timerElapsed() - (timer.carried || 0)) / 1000));
const isStopwatch = () => timer.mode === 'stopwatch';
const STOPWATCH_MAX_MS = 12 * 3600_000; // unutulan kronometre en fazla 12 saatte kendiliğinden biter
/** Ekranda gösterilecek süre: geri sayımda kalan, kronometrede geçen. */
const timerShown = () => (isStopwatch() ? Math.floor(timerElapsed() / 1000) * 1000 : timerRemaining());
const timerPct = () => (timer.status === 'idle' || isStopwatch() ? 0 : Math.min(100, (timerElapsed() / (timer.planned * 60_000)) * 100));

function fmtClock(ms) {
  const s = Math.ceil(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${String(m).padStart(2, '0')}:${sec}`;
}
function fmtDur(sec) {
  const m = Math.floor(sec / 60);
  if (m < 1) return sec > 0 ? '<1 dk' : '0 dk';
  const h = Math.floor(m / 60);
  return h ? `${h} sa${m % 60 ? ` ${m % 60} dk` : ''}` : `${m} dk`;
}

let timerTick = null;
function syncTimerTick() {
  clearInterval(timerTick);
  timerTick = timer.status === 'running' ? setInterval(onTimerTick, 1000) : null;
}
/**
 * Çalışma sayacı her gün 00:00'da sıfırlanır: süren oturumun gece yarısına kadarki kısmı önceki güne kaydedilir,
 * sayaç kesilmeden devam eder ama "Bugün" sıfırdan sayar. Uygulama kapalıyken geçen geceler için de açılışta yapılır.
 */
function splitTimerAtMidnight() {
  if (timer.status === 'idle' || !timer.startedAt) return false;
  let split = false;
  for (;;) {
    const midnight = new Date(timer.startedAt);
    midnight.setHours(24, 0, 0, 0);
    const mid = midnight.getTime();
    if (Date.now() < mid) break;
    let atMid = timer.elapsed + (timer.status === 'running' ? Math.max(0, mid - timer.runStart) : 0);
    atMid = Math.min(atMid, isStopwatch() ? STOPWATCH_MAX_MS : timer.planned * 60_000);
    const segMs = Math.max(0, atMid - (timer.carried || 0));
    if (segMs >= 60_000) {
      store.addSession({
        startedAt: timer.startedAt, endedAt: mid - 1000, actualSec: Math.round(segMs / 1000),
        plannedMin: isStopwatch() ? Math.min(180, Math.max(1, Math.round(segMs / 60_000))) : timer.planned,
      });
    }
    timer.carried = Math.max(timer.carried || 0, atMid);
    timer.startedAt = mid;
    split = true;
  }
  if (split) saveTimer();
  return split;
}

// Gün değişince (uygulama açık kalsa da) sayaç ve "Bugün" bilgileri yenilenir
let shownDay = store.dayKey(Date.now());
function onDayChange() {
  splitTimerAtMidnight();
  if (store.dayKey(Date.now()) === shownDay) return;
  shownDay = store.dayKey(Date.now());
  renderTimer();
  refreshStudyTime();
  if (state.view === 'home') { loadBoard(); loadActivity(); }
}
(function scheduleMidnight() {
  const next = new Date();
  next.setHours(24, 0, 1, 0);
  setTimeout(() => { onDayChange(); scheduleMidnight(); }, next - Date.now());
})();

function onTimerTick() {
  if (splitTimerAtMidnight() || store.dayKey(Date.now()) !== shownDay) onDayChange();
  if (timer.status === 'running' && isStopwatch() && timerElapsed() >= STOPWATCH_MAX_MS) { timerFinish(false); return; }
  if (timer.status === 'running' && !isStopwatch() && timerRemaining() <= 0) { timerFinish(true); return; }
  renderTimer();
}

function timerStart() {
  splitTimerAtMidnight();
  if (timer.status === 'idle') { timer.startedAt = Date.now(); timer.elapsed = 0; timer.carried = 0; }
  timer.status = 'running';
  timer.runStart = Date.now();
  saveTimer();
  syncTimerTick();
  scheduleTimerAlert();
  renderTimer();
  sync.heartbeat().catch(() => {});
}

function timerPause() {
  if (timer.status !== 'running') return;
  splitTimerAtMidnight();
  timer.elapsed = timerElapsed();
  timer.status = 'paused';
  saveTimer();
  syncTimerTick();
  cancelTimerAlert();
  renderTimer();
  sync.heartbeat().catch(() => {});
}

function timerReset() {
  Object.assign(timer, { status: 'idle', startedAt: 0, runStart: 0, elapsed: 0, carried: 0 });
  saveTimer();
  syncTimerTick();
  cancelTimerAlert();
  sync.heartbeat().catch(() => {});
}

/** Oturumu bitirir ve kaydeder. completed: süre doldu (erken bitirme değil). */
function timerFinish(completed) {
  if (timer.status === 'idle') return;
  splitTimerAtMidnight();
  const plannedMs = timer.planned * 60_000;
  const carried = timer.carried || 0; // gece yarısından önceki kısım zaten önceki güne kaydedildi
  const actualMs = Math.max(0, (completed ? plannedMs : Math.min(timerElapsed(), isStopwatch() ? STOPWATCH_MAX_MS : Infinity)) - carried);
  // Uygulama kapalıyken dolduysa bitiş anı, gerçek dolma anıdır
  const endedAt = completed && timer.status === 'running' ? timer.runStart + (plannedMs - timer.elapsed) : Date.now();
  // Kronometrede hedef yok; kayıtta hedef, çalışılan süre kadar sayılır
  const planned = isStopwatch() ? Math.min(180, Math.max(1, Math.round(actualMs / 60_000))) : timer.planned;
  const startedAt = timer.startedAt;
  timerReset();
  if (actualMs >= 60_000) {
    store.addSession({ startedAt, endedAt, plannedMin: planned, actualSec: Math.round(actualMs / 1000) });
  } else if (!completed && !carried) {
    toast('1 dakikadan kısa oturumlar kaydedilmez.', 'info');
  }
  renderTimer();
  refreshStudyTime();
  if (completed) {
    timerAlarm();
    const msg = `${planned} dakikalık çalışma tamamlandı. Bugün toplam ${fmtDur(store.studyStats().today)}.`;
    if (!isNative && document.hidden && 'Notification' in window && Notification.permission === 'granted') {
      new Notification('Süre doldu 🎉', { body: msg, icon: 'icons/icon-192.png' });
    }
    if (!modalOpen() || $('#tm-display')) {
      openModal(`
        <div class="ic-star" style="text-align:center;font-size:44px">${ic('trophy')}</div>
        <h2 style="text-align:center">Süre doldu!</h2>
        <p class="muted" style="text-align:center">${esc(msg)}</p>
        <div class="modal-actions">
          <button type="button" data-close>Tamam</button>
          <button type="submit" class="primary">Yeniden başlat (${planned} dk)</button>
        </div>`, { onSubmit: () => { timer.mode = 'countdown'; timer.planned = planned; timerStart(); } });
    } else {
      toast(`Süre doldu! ${msg}`, 'success', 8000);
    }
  } else if (actualMs >= 60_000) {
    toast(`Oturum kaydedildi: ${fmtDur(Math.round(actualMs / 1000))}.`, 'success');
  }
}

// Kısa üç bip + titreşim
/** Yeni mesaj sesi: kısa iki notalı "ding" (ses dosyası gerekmez). Ses seviyesi ayarı geçerli; %0'da sessiz. */
let msgAudio = null;
function messageSound() {
  const vol = speechVolume();
  if (!vol || prefs.chatSound === false) return;
  try {
    msgAudio ||= new (window.AudioContext || window.webkitAudioContext)();
    msgAudio.resume?.();
    const t0 = msgAudio.currentTime;
    [[988, 0], [1319, 0.11]].forEach(([freq, at]) => {
      const o = msgAudio.createOscillator();
      const g = msgAudio.createGain();
      o.type = 'sine';
      o.frequency.value = freq;
      o.connect(g);
      g.connect(msgAudio.destination);
      g.gain.setValueAtTime(0.0001, t0 + at);
      g.gain.exponentialRampToValueAtTime(0.25 * vol, t0 + at + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 0.32);
      o.start(t0 + at);
      o.stop(t0 + at + 0.34);
    });
  } catch { /* ses çalınamadı */ }
  navigator.vibrate?.(60);
}

function timerAlarm() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.35, 0.7].forEach((t) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = 880;
      o.connect(g);
      g.connect(ctx.destination);
      g.gain.setValueAtTime(0.0001, ctx.currentTime + t);
      g.gain.exponentialRampToValueAtTime(0.3, ctx.currentTime + t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + t + 0.3);
      o.start(ctx.currentTime + t);
      o.stop(ctx.currentTime + t + 0.32);
    });
  } catch { /* ses çalınamadı */ }
  navigator.vibrate?.([250, 120, 250, 120, 250]);
}

// Android: süre dolunca uygulama kapalı ya da ekran kilitliyken de bildirim gelsin
async function scheduleTimerAlert() {
  if (isStopwatch()) return; // kronometrede dolacak bir süre yok
  if (NativeNotif) {
    try {
      const perm = await NativeNotif.checkPermissions();
      if (perm.display !== 'granted' && (await NativeNotif.requestPermissions()).display !== 'granted') return;
      await NativeNotif.cancel({ notifications: [{ id: TIMER_NOTIF_ID }] }).catch(() => {});
      await NativeNotif.schedule({
        notifications: [{
          id: TIMER_NOTIF_ID,
          title: 'Süre doldu 🎉',
          body: `${timer.planned} dakikalık çalışma tamamlandı.`,
          schedule: { at: new Date(Date.now() + timerRemaining()), allowWhileIdle: true },
        }],
      });
    } catch (e) { console.warn('Bildirim planlanamadı', e); }
  } else if ('Notification' in window && Notification.permission === 'default') {
    // Bilgisayarda: sekme arka plandayken süre dolunca sistem bildirimi için izin iste
    Notification.requestPermission().catch(() => {});
  }
}
function cancelTimerAlert() {
  NativeNotif?.cancel({ notifications: [{ id: TIMER_NOTIF_ID }] }).catch(() => {});
}

/** Sol menüdeki sayaç kutusu, mobil üst çubuk göstergesi ve açık sayaç penceresi. */
function renderTimer() {
  const stats = store.studyStats(liveSec());
  const idle = timer.status === 'idle';
  const left = fmtClock(timerShown());
  const pct = timerPct();
  const widget = $('#timer-widget');
  widget.classList.toggle('running', timer.status === 'running');
  widget.classList.toggle('paused', timer.status === 'paused');
  widget.innerHTML = idle
    ? `<span class="tw-icon">${ICON.timer}</span><span class="tw-main">Çalışma sayacı</span>
       <span class="tw-sub">Bugün <b>${fmtDur(stats.today)}</b>${stats.streak > 1 ? ` · ${ic('flame')} ${stats.streak} gün` : ''}</span>`
    : `<span class="tw-icon">${timer.status === 'paused' ? ICON.pause : ICON.timer}</span><span class="tw-main tw-clock">${left}</span>
       <span class="tw-sub">${timer.status === 'paused' ? 'Duraklatıldı' : isStopwatch() ? 'Kronometre' : `${timer.planned} dk oturum`} · Bugün <b>${fmtDur(stats.today)}</b></span>
       ${isStopwatch() ? '' : `<span class="tw-bar"><span style="width:${pct}%"></span></span>`}`;
  const chip = $('#timer-chip');
  chip.innerHTML = idle ? ICON.timer : `${timer.status === 'paused' ? ICON.pause : ICON.timer}<span>${left}</span>`;
  chip.classList.toggle('active', !idle);
  document.title = timer.status === 'running' ? `${left} · Kelime` : 'Kelime';
  const home = $('#home-today');
  if (home) home.textContent = fmtDur(stats.today);
  if ($('#tm-display')) renderTimerModal(false);
  renderEssayTimerBtn();
  renderReadingTimerBtn();
}

function timerModal() {
  const form = openModal(`
    <h2>${ic('timer')} Çalışma sayacı</h2>
    <div class="tm-display" id="tm-display"></div>
    <div class="tm-progress"><span id="tm-bar"></span></div>
    <div id="tm-setup">
      <div class="seg tm-mode" role="tablist">
        <button type="button" role="tab" data-tm-mode="countdown">${ic('timer')} Geri sayım</button>
        <button type="button" role="tab" data-tm-mode="stopwatch">${ic('history')} Kronometre</button>
      </div>
      <p class="muted tm-sw-note">Sıfırdan başlar, sen bitirene kadar çalıştığın süreyi sayar.</p>
      <div class="tm-cd">
      <label>Süre <small><b id="tm-min">${timer.planned}</b> dakika</small>
        <input type="range" id="tm-range" min="1" max="180" step="1" value="${timer.planned}"></label>
      <div class="tm-presets">${TIMER_PRESETS.map((m) => `<button type="button" data-tm-preset="${m}">${m} dk</button>`).join('')}
        <input type="number" id="tm-number" min="1" max="180" inputmode="numeric" value="${timer.planned}" title="Dakika (1-180)"></div>
      </div>
    </div>
    <div class="tm-actions" id="tm-actions"></div>
    <div class="tm-summary" id="tm-summary"></div>
    <h3 class="tm-h">Geçmiş</h3>
    <div class="tm-history" id="tm-history"></div>
    <div class="modal-actions"><button type="button" data-close>Kapat</button></div>`, { wide: true });

  const setPlanned = (m) => {
    timer.planned = Math.min(180, Math.max(1, Math.round(Number(m) || 1)));
    saveTimer();
    $('#tm-range', form).value = timer.planned;
    $('#tm-number', form).value = timer.planned;
    $('#tm-min', form).textContent = timer.planned;
    renderTimerModal(false);
  };
  $('#tm-range', form).addEventListener('input', (e) => setPlanned(e.target.value));
  $('#tm-number', form).addEventListener('change', (e) => setPlanned(e.target.value));
  form.addEventListener('click', (e) => {
    const preset = e.target.closest('[data-tm-preset]')?.dataset.tmPreset;
    if (preset) return setPlanned(preset);
    const mode = e.target.closest('[data-tm-mode]')?.dataset.tmMode;
    if (mode) {
      if (timer.status === 'idle') { timer.mode = mode; saveTimer(); renderTimer(); }
      return renderTimerModal(true);
    }
    const act = e.target.closest('[data-tm]')?.dataset.tm;
    if (act === 'start' || act === 'resume') timerStart();
    else if (act === 'pause') timerPause();
    else if (act === 'finish') timerFinish(false);
    else if (act === 'cancel') {
      confirmBox('Bu oturum kaydedilmeden iptal edilecek.', { ok: 'İptal et', danger: true }).then((yes) => {
        if (yes) { timerReset(); renderTimer(); }
        timerModal();
      });
      return;
    } else {
      const del = e.target.closest('[data-tm-del]')?.dataset.tmDel;
      if (del) {
        confirmBox('Bu oturum geçmişten silinecek.', { ok: 'Sil', danger: true }).then((yes) => {
          if (yes) { store.deleteSession(del); refreshStudyTime(); renderTimer(); }
          timerModal();
        });
      }
      return;
    }
    renderTimerModal(true);
  });
  renderTimerModal(true);
}

/** full: butonları ve geçmişi de yeniden çiz (her saniye sadece saat güncellenir). */
function renderTimerModal(full) {
  const idle = timer.status === 'idle';
  $('#tm-display').textContent = fmtClock(idle && !isStopwatch() ? timer.planned * 60_000 : timerShown());
  $('#tm-display').classList.toggle('paused', timer.status === 'paused');
  $('#tm-bar').parentElement.classList.toggle('hidden', isStopwatch());
  $('#tm-bar').style.width = `${timerPct()}%`;
  const st = store.studyStats(liveSec());
  $('#tm-summary').innerHTML = `<span>Bugün <b>${fmtDur(st.today)}</b></span><span>Bu hafta <b>${fmtDur(st.weekTotal)}</b></span>
    <span>${ic('flame')} Seri <b>${st.streak} gün</b></span>`;
  if (!full) return;
  $('#tm-setup').classList.toggle('hidden', !idle);
  $('#tm-setup').classList.toggle('stopwatch', isStopwatch());
  $$('[data-tm-mode]').forEach((b) => {
    b.classList.toggle('active', b.dataset.tmMode === timer.mode);
    b.setAttribute('aria-selected', String(b.dataset.tmMode === timer.mode));
  });
  $('#tm-actions').innerHTML = idle
    ? `<button type="button" class="primary big" data-tm="start">${ic('play')} Başlat</button>`
    : `${timer.status === 'running'
      ? `<button type="button" class="big" data-tm="pause">${ic('pause')} Duraklat</button>`
      : `<button type="button" class="primary big" data-tm="resume">${ic('play')} Devam et</button>`}
       <button type="button" class="big" data-tm="finish" title="Şu ana kadarki süreyi kaydet">${ic('check')} Bitir ve kaydet</button>
       <button type="button" class="danger-ghost" data-tm="cancel">İptal</button>`;
  renderTimerHistory();
}

function renderTimerHistory() {
  const box = $('#tm-history');
  if (!box) return;
  const sessions = store.listSessions(30);
  if (!sessions.length) {
    box.innerHTML = '<div class="muted" style="font-size:13px">Henüz kayıtlı oturum yok. İlk oturumunu başlat!</div>';
    return;
  }
  const groups = new Map();
  for (const s of sessions) {
    const k = store.dayKey(s.started_at * 1000);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(s);
  }
  const time = (sec) => new Date(sec * 1000).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
  box.innerHTML = [...groups.values()].map((list) => {
    const total = list.reduce((a, s) => a + s.actual_sec, 0);
    const label = new Date(list[0].started_at * 1000).toLocaleDateString('tr-TR', { weekday: 'long', day: 'numeric', month: 'long' });
    return `<div class="tm-day"><span>${esc(label)}</span><b>${fmtDur(total)}</b></div>
      ${list.map((s) => `<div class="tm-item">
        <span>${time(s.started_at)} – ${time(s.ended_at)}</span>
        <span><b>${fmtDur(s.actual_sec)}</b>${s.actual_sec < s.planned_min * 60 - 30 ? ` <span class="muted">/ ${s.planned_min} dk</span>` : ''}</span>
        <span class="muted tm-dev">${esc(s.device || '')}</span>
        <button type="button" class="icon-btn small" data-tm-del="${s.id}" title="Sil" aria-label="Oturumu sil">${ic('x')}</button>
      </div>`).join('')}`;
  }).join('');
}

/* ---- çalışma panosu: bugün kim ne kadar çalıştı (motivasyon) */

const board = { myVisibility: 'shared', timer: null };
const ONLINE_WINDOW = 150 * 1000; // son 2,5 dakikada sinyal gelmişse çevrimiçi

async function loadBoard() {
  const box = $('#board');
  if (!box) return;
  clearTimeout(board.timer);
  const since = new Date();
  since.setHours(0, 0, 0, 0);
  let rows;
  try {
    rows = await sync.fetchBoard(since);
  } catch (e) {
    box.innerHTML = `<div class="muted">Pano yüklenemedi: ${esc(e.message)}</div>`;
    return;
  }
  if (!$('#board')) return; // bu arada başka ekrana geçildi
  if (rows === null) { box.remove(); return; } // sunucuda pano henüz kurulmadı
  const me = rows.find((r) => r.is_me);
  if (me) board.myVisibility = me.visibility;
  const now = Date.now();
  const isOnline = (r) => !!r.last_seen && now - new Date(r.last_seen).getTime() < ONLINE_WINDOW;
  // Canlı süre sadece çevrimiçi ve sayacı çalışan kişide eklenir (uygulamayı kapatanınki donar)
  const live = (r) => (r.studying_since && isOnline(r) ? Math.max(0, Math.floor(now / 1000) - Number(r.studying_since)) : 0);
  const list = rows.map((r) => ({
    ...r,
    // kendi satırında cihazdaki gerçek değerleri kullan (henüz eşitlenmemiş olabilir)
    seconds: r.is_me ? store.studyStats(liveSec()).today : r.seconds_today + live(r),
    online: r.is_me || isOnline(r),
    studying: r.is_me ? timer.status === 'running' : !!r.studying_since && isOnline(r),
  })).sort((a, b) => b.seconds - a.seconds || b.words_today - a.words_today);
  const onlineOthers = list.filter((r) => r.online && !r.is_me).length;
  const others = list.filter((r) => !r.is_me).length;
  box.innerHTML = `
    <div class="board-head">
      <h3>${ic('users')} Bugün</h3>
      ${onlineOthers ? `<span class="board-online" title="Çevrimiçi">${onlineOthers}<i class="presence on"></i></span>` : ''}
    </div>
    <div class="board-list">${list.slice(0, 4).map((r) => `
      <div class="board-row tappable ${r.is_me ? 'me' : ''}" data-act="user-stats" data-peer="${r.user_id}" data-name="${esc(r.is_me ? 'Sen' : r.display_name || '')}" data-me="${r.is_me ? 1 : ''}" title="İstatistikleri gör · ${esc(r.display_name || '')}: bugün ${r.words_today} kelime, ${fmtDur(r.seconds)}${r.studying ? ' · şu an çalışıyor' : ''}">
        <span class="avatar sm">${esc((r.display_name || '?').charAt(0).toLocaleUpperCase('tr'))}<i class="presence ${r.online ? 'on' : ''}"></i></span>
        <span class="board-info">
          <span class="board-name">${esc(r.is_me ? 'Sen' : r.display_name || 'Kullanıcı')}</span>
          <span class="board-stats">${ic('note', 'Bugünkü kelime')} ${r.words_today} · <span class="${r.studying ? 'board-live' : ''}">${ic('timer', 'Çalışma süresi')} ${fmtDur(r.seconds)}</span></span>
        </span>
      </div>`).join('')}
    </div>
    ${list.length > 4 ? `<div class="muted board-more">+${list.length - 4} kişi</div>` : ''}
    ${others ? '' : '<p class="muted board-empty">Desteni paylaş, arkadaşların burada görünsün.</p>'}`;
  // Ana sayfa açıkken dakikada bir yenile
  board.timer = setTimeout(() => { if (state.view === 'home' && !document.hidden) loadBoard(); }, 60_000);
}

/* ---- etkinlik akışı: ortak destedekiler ne ekledi, ne kadar çalıştı */

const activity = { groups: [], limit: 12, timer: null };
const ACT_GROUP_GAP = 2 * 3600 * 1000; // aynı kişinin aynı desteye 2 saat içinde eklediği kelimeler tek satır

async function loadActivity() {
  const box = $('#activity');
  if (!box) return;
  clearTimeout(activity.timer);
  let rows;
  try { rows = await sync.fetchActivity(7); } catch (e) {
    if (!activity.groups.length) box.innerHTML = `<div class="act-head"><h3>${ic('news')} Destedekilerin son etkinlikleri</h3></div><div class="muted">Etkinlikler yüklenemedi: ${esc(e.message)}</div>`;
    return;
  }
  if (!$('#activity')) return;
  if (rows === null) { box.remove(); return; } // sunucuda fonksiyon henüz yok
  // Satırlar yeniden eskiye gelir; art arda gelen aynı kişi + aynı deste kelime eklemeleri birleştirilir
  const groups = [];
  for (const r of rows) {
    const t = new Date(r.at).getTime();
    const last = groups[groups.length - 1];
    if (r.kind === 'card' && last?.kind === 'card' && last.user_id === r.user_id && last.deck_id === r.deck_id
        && last.oldest - t < ACT_GROUP_GAP) {
      last.words.push(r.word);
      last.oldest = t;
    } else if (r.kind === 'card') {
      groups.push({ kind: 'card', user_id: r.user_id, name: r.display_name, deck_id: r.deck_id, deck: r.deck_name, at: t, oldest: t, words: [r.word] });
    } else {
      groups.push({ kind: 'study', user_id: r.user_id, name: r.display_name, at: t, seconds: r.seconds });
    }
  }
  activity.groups = groups;
  renderActivity();
  activity.timer = setTimeout(() => { if (state.view === 'home' && !document.hidden) loadActivity(); }, 120_000);
}

function renderActivity() {
  const box = $('#activity');
  if (!box) return;
  const list = activity.groups.slice(0, activity.limit);
  const body = list.length
    ? `<div class="act-list">${list.map((g) => {
      const initial = esc((g.name || '?').charAt(0).toLocaleUpperCase('tr'));
      const words = g.kind === 'card' ? g.words.join(', ') : '';
      // Sütunlar bütün satırlarda hizalı: simge | baş harf | ad | deste | ne yaptı | zaman
      return `<div class="act-row act-${g.kind}" title="${esc(g.kind === 'card' ? `${g.name} · ${g.deck}: ${words}` : `${g.name}: ${fmtDur(g.seconds)} çalıştı`)}">
        <span class="act-ic">${g.kind === 'card' ? ic('note', 'Kelime ekleme') : ic('timer', 'Çalışma')}</span>
        <span class="avatar sm">${initial}</span>
        <button type="button" class="link-btn act-name" data-act="user-stats" data-peer="${g.user_id}" data-name="${esc(g.name || '')}" title="İstatistikleri gör">${esc(g.name || 'Biri')}</button>
        <span class="act-deckcol">${g.kind === 'card' ? `<button type="button" class="link-btn act-deck" data-deck="${g.deck_id}">${esc(g.deck)}</button>` : ''}</span>
        <span class="act-detail">${g.kind === 'card'
          ? `<span class="muted">${g.words.length > 1 ? `${g.words.length} kelime` : 'kelime'} ekledi:</span> ${esc(words)}`
          : `<b>${fmtDur(g.seconds)}</b> <span class="muted">çalıştı</span>`}</span>
        <span class="act-time" title="${esc(new Date(g.at).toLocaleString('tr-TR'))}">${timeAgo(g.at)}</span>
      </div>`;
    }).join('')}</div>
    ${activity.groups.length > list.length ? '<button type="button" class="link-btn act-more" data-act="activity-more">Daha fazla göster</button>' : ''}`
    : `<p class="muted act-empty">Son 7 günde ortak destelerinde etkinlik yok. Bir desteni paylaş (deste › ${ic('gear', 'Ayarlar')} › Paylaş); katılanların eklediği kelimeler ve çalışmaları burada görünür.</p>`;
  box.innerHTML = `<div class="act-head"><h3>${ic('news')} Destedekilerin son etkinlikleri</h3><span class="muted">son 7 gün</span></div>${body}`;
}

/* ---- kişinin geçmiş performansı (panoda / akışta kişiye tıklayınca) */

async function userStatsModal(userId, name, isMe = false) {
  const form = openModal(`<div class="us-box"><div class="muted">Yükleniyor…</div></div>
    <div class="modal-actions">
      ${!isMe && !chat.missing ? `<button type="button" data-act="chat-open" data-peer="${esc(userId)}" data-name="${esc(name)}" data-close>${ic('chat')} Mesaj gönder</button>` : ''}
      <span class="spacer"></span><button type="button" class="primary" data-close>Kapat</button>
    </div>`, { wide: true });
  const box = $('.us-box', form);
  let days;
  try { days = await sync.userStats(userId, 28); } catch (e) { box.innerHTML = `<p class="muted">İstatistikler yüklenemedi: ${esc(e.message)}</p>`; return; }
  if (!$('.us-box')) return; // pencere kapatıldı
  if (days === null) { box.innerHTML = '<p class="muted">İstatistikler sunucuda henüz kurulmadı. Uygulama yöneticisinin istatistik SQL dosyasını çalıştırması gerekiyor.</p>'; return; }
  if (!days.length) { box.innerHTML = `<h2>${esc(name)}</h2><p class="muted">Bu kişi istatistiklerini paylaşmıyor.</p>`; return; }
  // Sunucudaki tarihler "YYYY-AA-GG"; yerel tarih olarak okunur
  const list = days.map((d) => ({ date: new Date(`${d.day}T00:00:00`), sec: d.seconds, words: d.words }));
  // kendi satırın: bugünkü canlı sayaç da eklenir
  if (isMe) list[list.length - 1].sec = store.studyStats(liveSec()).today;
  const week = list.slice(-7);
  const sum = (xs, k) => xs.reduce((a, x) => a + x[k], 0);
  let streak = 0;
  for (let i = list.length - 1 - (list[list.length - 1].sec < 60 ? 1 : 0); i >= 0 && list[i].sec >= 60; i--) streak++;
  const best = list.reduce((a, x) => (x.sec > a.sec ? x : a), list[0]);
  const activeDays = list.filter((x) => x.sec >= 60).length;
  const dayName = (d, opts) => d.toLocaleDateString('tr-TR', opts);
  const maxWeek = Math.max(...week.map((d) => d.sec), 1);
  const maxAll = Math.max(...list.map((d) => d.sec), 1);
  const level = (sec) => (sec < 60 ? 0 : Math.min(4, 1 + Math.floor((sec / maxAll) * 3.999)));
  box.innerHTML = `
    <div class="us-head">
      <span class="avatar">${esc((name || '?').charAt(0).toLocaleUpperCase('tr'))}</span>
      <div><h2>${esc(name)}</h2><div class="muted">Son 4 haftanın çalışma geçmişi</div></div>
    </div>
    <div class="us-tiles">
      <div class="us-tile"><span class="muted">Son 7 gün</span><b>${fmtDur(sum(week, 'sec'))}</b><small>${sum(week, 'words')} kelime eklendi</small></div>
      <div class="us-tile"><span class="muted">Son 4 hafta</span><b>${fmtDur(sum(list, 'sec'))}</b><small>${sum(list, 'words')} kelime · ${activeDays} gün çalıştı</small></div>
      <div class="us-tile"><span class="muted">Seri</span><b>${streak ? `${ic('flame')} ${streak} gün` : '—'}</b><small>arka arkaya çalışılan gün</small></div>
      <div class="us-tile"><span class="muted">En iyi gün</span><b>${best.sec >= 60 ? fmtDur(best.sec) : '—'}</b><small>${best.sec >= 60 ? esc(dayName(best.date, { weekday: 'long', day: 'numeric', month: 'short' })) : 'henüz yok'}</small></div>
    </div>
    <h4 class="us-h">Son 7 gün</h4>
    <div class="st-week us-week">${week.map((d, i) => `
      <div class="st-day ${i === 6 ? 'today' : ''}" title="${esc(dayName(d.date, { day: 'numeric', month: 'long' }))}: ${fmtDur(d.sec)} · ${d.words} kelime">
        <span class="st-val">${d.sec >= 60 ? Math.round(d.sec / 60) : ''}</span>
        <span class="st-bar"><span style="height:${Math.max(d.sec ? 6 : 0, (d.sec / maxWeek) * 100)}%"></span></span>
        <span class="st-lbl">${esc(dayName(d.date, { weekday: 'short' }))}</span>
        <span class="us-words">${d.words ? `${ic('note', 'Eklenen kelime')} ${d.words}` : ''}</span>
      </div>`).join('')}
    </div>
    <h4 class="us-h">Son 4 hafta <small class="muted">her kare bir gün · koyu = daha çok çalışma</small></h4>
    <div class="us-heat">${list.map((d) => `<span class="lv${level(d.sec)}" title="${esc(dayName(d.date, { weekday: 'short', day: 'numeric', month: 'short' }))}: ${fmtDur(d.sec)} · ${d.words} kelime"></span>`).join('')}</div>`;
}

/** Ana sayfadaki "Bugün çalıştın" kutusu. */
function studyTimePanel() {
  const st = store.studyStats(liveSec());
  const max = Math.max(...st.week.map((d) => d.sec), 1);
  const days = ['Pz', 'Pt', 'Sa', 'Ça', 'Pe', 'Cu', 'Ct'];
  const due = state.decks.reduce((a, d) => ({ n: a.n + d.new, l: a.l + d.learn, r: a.r + d.review }), { n: 0, l: 0, r: 0 });
  const dueTotal = due.n + due.l + due.r;
  return `
    <section class="stat-row" id="study-time">
      <div class="stat-card st-today">
        <span class="stat-label">Bugün çalıştın</span>
        <b id="home-today" class="stat-big">${fmtDur(st.today)}</b>
        <span class="muted st-meta">Bu hafta ${fmtDur(st.weekTotal)}</span>
        <button class="accent" data-act="timer">${ICON.timer}${timer.status === 'idle' ? 'Sayacı başlat' : 'Sayacı aç'}</button>
      </div>
      <div class="stat-card stat-due">
        <span class="stat-label">Bekleyen kartlar</span>
        <b class="stat-big">${dueTotal}</b>
        <span class="due-pills">${num(due.n, 'n-new')} yeni · ${num(due.l, 'n-learn')} öğreniliyor · ${num(due.r, 'n-review')} tekrar</span>
        ${dueTotal ? '<button class="primary" data-act="study-next">Çalışmaya başla</button>' : '<span class="muted st-meta">Bugünlük her şey tamam</span>'}
      </div>
      <div class="stat-card stat-streak">
        <span class="stat-label">Seri · son 7 gün</span>
        <b class="stat-big">${st.streak ? `<span class="flame">${ICON.flame}</span>${st.streak} gün` : '—'}</b>
      <div class="st-week" title="Son 7 gün">
        ${st.week.map((d) => `<div class="st-day ${d.today ? 'today' : ''}" title="${esc(d.date.toLocaleDateString('tr-TR', { day: 'numeric', month: 'long' }))}: ${fmtDur(d.sec)}">
          <span class="st-val">${d.sec >= 60 ? Math.round(d.sec / 60) : ''}</span>
          <span class="st-bar"><span style="height:${Math.max(d.sec ? 6 : 0, (d.sec / max) * 100)}%"></span></span>
          <span class="st-lbl">${days[d.date.getDay()]}</span>
        </div>`).join('')}
      </div>
      </div>
    </section>`;
}

// Her desteye kalıcı bir renk (id'den): kartlarda üst şerit ve nokta
const DECK_COLORS = ['var(--accent)', 'var(--sage)', 'var(--slate)', 'var(--learn)', '#8E6C8A', '#4E8A86'];
function deckColor(id) {
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return DECK_COLORS[h % DECK_COLORS.length];
}

function deckTileHtml(d) {
  const role = d.role !== 'owner' ? ROLES[d.role] : d.shared ? 'paylaşılıyor' : '';
  const due = d.new + d.learn + d.review;
  return `<button class="tile" data-deck="${d.id}" style="--deck:${deckColor(d.id)}">
    <span class="t-top"><span class="t-dot"></span><span class="badge">${esc(langName(d.language))}</span>${role ? `<span class="t-role">${esc(role)}</span>` : ''}</span>
    <span class="t-name">${esc(d.name)}</span>
    <span class="t-sub">${d.total} kart · ${due ? `<b>${due}</b> bekliyor` : 'bugünlük tamam'}</span>
    <span class="counts">${num(d.new, 'n-new')}${num(d.learn, 'n-learn')}${num(d.review, 'n-review')}</span>
  </button>`;
}

/* ---- Desteler sayfası (ikon çubuğundaki 📚) */
function showDecks() {
  leaveStudy();
  state.view = 'decks';
  document.body.classList.remove('menu-open');
  renderSidebar();
  setTitle('Desteler');
  const cards = state.decks.reduce((a, d) => a + d.total, 0);
  main.innerHTML = `
    <div class="page decks-page">
      <header class="deck-head">
        <button class="icon-btn head-btn" data-act="home" title="Ana sayfaya dön (Esc)" aria-label="Ana sayfaya dön">${ICON.home}</button>
        <div class="deck-title"><h1>Desteler</h1><div class="sub">${state.decks.length} deste · ${cards} kart</div></div>
        <div class="head-actions">
          ${sync.enabled ? '<button data-act="join">Kodla katıl</button>' : ''}
          <button data-act="import">İçe aktar</button>
          <button class="primary" data-act="new-deck">+ Yeni deste</button>
        </div>
      </header>
      ${state.decks.length ? `<input type="search" id="deck-filter" class="deck-filter" placeholder="Deste ara…" value="${esc(state.deckFilter || '')}">
        <div class="tiles" id="deck-grid">${state.decks.map(deckTileHtml).join('')}</div>`
        : '<div class="panel empty">Henüz deste yok. “+ Yeni deste” ile oluştur, bir JSON dosyası içe aktar ya da paylaşım koduyla bir desteye katıl.</div>'}
    </div>`;
  const filter = $('#deck-filter');
  const apply = () => {
    state.deckFilter = filter.value;
    const q = filter.value.trim().toLocaleLowerCase('tr');
    $$('#deck-grid .tile').forEach((t) => t.classList.toggle('hidden', !!q && !t.querySelector('.t-name').textContent.toLocaleLowerCase('tr').includes(q)));
  };
  filter?.addEventListener('input', apply);
  if (filter) apply();
}

/* ---- telefonda ayarlar (tema, seslendirme, hesap) */
function settingsModal() {
  const mode = prefs.theme || 'system';
  const form = openModal(`
    <h2>Ayarlar</h2>
    <div class="settings-list">
      <div class="settings-row"><span>Tema</span>
        <div class="seg tabs" role="group" aria-label="Tema">${[['system', 'monitor', 'Sistem'], ['light', 'sun', 'Açık'], ['dark', 'moon', 'Koyu']].map(([k, i, l]) => `<button type="button" data-theme-set="${k}" class="${mode === k ? 'on' : ''}" aria-pressed="${mode === k}">${ic(i)} ${l}</button>`).join('')}</div>
      </div>
      <button type="button" class="settings-link" data-act="speech-settings">${ic('speaker')} Seslendirme ve bildirim sesi <span aria-hidden="true">›</span></button>
      <button type="button" class="settings-link" data-act="account">${ic('user')} ${sync.user() ? 'Hesap ve eşitleme' : 'Giriş yap / Kayıt ol'} <span aria-hidden="true">›</span></button>
      <button type="button" class="settings-link" data-act="timer">${ic('timer')} Çalışma sayacı ve geçmişi <span aria-hidden="true">›</span></button>
      ${isAdmin() ? `<button type="button" class="settings-link" data-act="admin">${ic('key')} Admin paneli <span aria-hidden="true">›</span></button>` : ''}
    </div>
    <div class="modal-actions"><button type="button" class="primary" data-close>Tamam</button></div>`);
  form.addEventListener('click', (e) => {
    const k = e.target.closest('[data-theme-set]')?.dataset.themeSet;
    if (!k) return;
    prefs.theme = k;
    savePrefs();
    applyTheme();
    $$('[data-theme-set]', form).forEach((b) => {
      b.classList.toggle('on', b.dataset.themeSet === k);
      b.setAttribute('aria-pressed', String(b.dataset.themeSet === k));
    });
  });
}

function refreshStudyTime() {
  const el = $('#study-time');
  if (el) {
    const tmp = document.createElement('div');
    tmp.innerHTML = studyTimePanel();
    patchNode(el, tmp.firstElementChild);
  }
  renderTimerHistory();
}

/* =========================================================== IELTS yazıları */

const ESSAY_TASKS = {
  task2: { label: 'Task 2 · Essay', min: 250, max: 320, minutes: 40 },
  task1: { label: 'Academic Task 1 · Rapor', min: 150, max: 200, minutes: 20 },
  gt1: { label: 'General Task 1 · Mektup', min: 150, max: 200, minutes: 20 },
  free: { label: 'Serbest yazı', min: 0, max: 0, minutes: 0 },
};

// IELTS sayımı: boşlukla ayrılan her parça bir kelimedir (bilgisayarlı sınavdaki sayaç gibi).
// İçinde harf ya da rakam olmayan parçalar (–, &, ...) kelime sayılmaz.
// Böylece don't, well-known, 2020, 45% tek kelime; a, the ve dolgu kelimeleri de sayılır.
const essayTokens = (text) => text.split(/\s+/).filter((t) => /[\p{L}\p{N}]/u.test(t));
const normToken = (t) => t.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');

/** Sorudan aynen kopyalanmış görünen kelimeler: soruyla ortak, en az 6 kelimelik ardışık diziler. */
function copiedFromPrompt(tokens, prompt) {
  const N = 6;
  const p = essayTokens(prompt).map(normToken).filter(Boolean);
  if (p.length < N || tokens.length < N) return { count: 0, phrases: [] };
  const grams = new Set();
  for (let i = 0; i + N <= p.length; i++) grams.add(p.slice(i, i + N).join(' '));
  const words = tokens.map(normToken);
  const marked = new Array(words.length).fill(false);
  for (let i = 0; i + N <= words.length; i++) {
    if (grams.has(words.slice(i, i + N).join(' '))) for (let j = i; j < i + N; j++) marked[j] = true;
  }
  const phrases = [];
  let run = [];
  marked.forEach((m, i) => {
    if (m) run.push(tokens[i]);
    if ((!m || i === marked.length - 1) && run.length) { phrases.push(run.join(' ')); run = []; }
  });
  return { count: marked.filter(Boolean).length, phrases };
}

const FILLERS = ['very', 'really', 'basically', 'actually', 'literally', 'just', 'stuff', 'things', 'thing',
  'a lot of', 'lots of', 'kind of', 'sort of', 'you know', 'i mean', 'etc'];
const STOPWORDS = new Set(('a an the and or but if so of to in on at by for with from as is are was were be been being '
  + 'this that these those it its they them their there here he she his her we our you your i me my not no can could '
  + 'will would should may might must do does did have has had which who whom what when where why how than then also '
  + 'more most some any such into about over after before between because while all each other many much very').split(' '));

export function analyzeEssay(body, prompt) {
  const tokens = essayTokens(body);
  const copied = copiedFromPrompt(tokens, prompt || '');
  const lower = ` ${body.toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ')} `;
  const fillers = FILLERS.map((f) => [f, (lower.match(new RegExp(` ${f} `, 'g')) || []).length]).filter(([, n]) => n);
  const freq = new Map();
  for (const t of tokens) {
    const w = normToken(t);
    if (w.length > 2 && !STOPWORDS.has(w) && !/^\d+$/.test(w)) freq.set(w, (freq.get(w) || 0) + 1);
  }
  const repeated = [...freq].filter(([, n]) => n >= 4).sort((a, b) => b[1] - a[1]).slice(0, 6);
  const blocks = body.split(/\n\s*\n/).filter((b) => b.trim());
  const lines = body.split('\n').filter((l) => l.trim());
  return {
    words: tokens.length,
    net: tokens.length - copied.count,
    copied,
    fillers,
    repeated,
    paragraphs: blocks.length > 1 ? blocks.length : lines.length,
    sentences: (body.match(/[\p{L}\p{N})"'”’][.!?]+(?=\s|$)/gu) || []).length,
  };
}

const essayTitle = (e) => e.title.trim() || (e.body.trim() ? `${essayTokens(e.body).slice(0, 6).join(' ')}…` : 'Başlıksız yazı');

function showEssays() {
  leaveStudy();
  state.view = 'essays';
  document.body.classList.remove('menu-open');
  renderSidebar();
  setTitle('Yazılarım');
  const essays = store.listEssays();
  main.innerHTML = `
    <div class="page">
      <header class="deck-head">
        <button class="icon-btn head-btn" data-act="home" title="Ana sayfaya dön (Esc)" aria-label="Ana sayfaya dön">${ICON.home}</button>
        <div class="deck-title">
          <h1>Yazılarım</h1>
          <div class="sub">IELTS Writing · ${essays.length} yazı</div>
        </div>
        <button class="primary" data-act="essay-new">+ Yeni yazı</button>
      </header>
      ${essaysTabs('essays')}
      ${essays.length ? `<div class="essay-list">${essays.map((e) => {
        const t = ESSAY_TASKS[e.task] || ESSAY_TASKS.free;
        const ok = !t.min || e.words >= t.min;
        return `<button class="essay-item" data-essay="${e.id}">
          <span class="ei-title">${esc(essayTitle(e))}</span>
          <span class="ei-meta"><span class="badge">${esc(t.label)}</span>
            <span class="${ok ? 'ei-ok' : 'ei-short'}">${e.words}${t.min ? ` / ${t.min}` : ''} kelime</span>
            <span class="muted">${new Date(e.edited_at * 1000).toLocaleDateString('tr-TR', { day: 'numeric', month: 'short', year: 'numeric' })}</span></span>
          ${e.body.trim() ? `<span class="ei-preview">${esc(e.body.trim().slice(0, 160))}</span>` : ''}
        </button>`;
      }).join('')}</div>` : '<div class="panel empty">Henüz yazı yok. “+ Yeni yazı” ile ilk essay’ini yaz.</div>'}
      <details class="panel ielts-rules">
        <summary><b>IELTS’te kelimeler nasıl sayılır?</b></summary>
        <ul>
          <li>Yazdığın <b>her kelime sayılır</b>: <i>a, the, and, in</i> gibi küçük kelimeler ve <i>actually, basically, really</i> gibi dolgu kelimeleri de. Dolgu kelimeleri sayıya eklenir ama puanına katkı yapmaz; gereksizse çıkar.</li>
          <li>Kısaltmalar (<i>don't, it's</i>) <b>tek kelime</b> sayılır. Akademik yazıda kısaltma kullanmaman önerilir.</li>
          <li>Tireli kelimeler (<i>well-known, long-term</i>) <b>tek kelime</b> sayılır.</li>
          <li>Rakamla yazılan sayılar (<i>2020, 45%</i>) <b>tek kelime</b> sayılır.</li>
          <li><b>Sorudan aynen kopyaladığın ifadeler sayılmaz.</b> Soruyu “Soru metni” alanına yapıştırırsan uygulama kopya kısımları bulup sayıdan düşer.</li>
          <li>Alt sınır: Task 1 için <b>150</b>, Task 2 için <b>250</b> kelime. Altında kalırsan puan kaybedersin. Üst sınır yok, ama çok uzun yazmak zaman kaybettirir ve hata riskini artırır.</li>
          <li>Task 2’de başlık yazmana gerek yok.</li>
          <li>Bilgisayarlı sınavdaki sayaç boşlukla ayrılan her parçayı bir kelime sayar; bu uygulama da aynı şekilde sayar.</li>
        </ul>
      </details>
    </div>`;
}

function newEssayModal() {
  openModal(`
    <h2>Yeni yazı</h2>
    <div class="task-choices">${Object.entries(ESSAY_TASKS).map(([k, t], i) => `
      <label class="radio task-choice"><input type="radio" name="task" value="${k}" ${i === 0 ? 'checked' : ''}>
        <span><b>${esc(t.label)}</b><small>${t.min ? `en az ${t.min} kelime · ${t.minutes} dk` : 'kelime sınırı yok'}</small></span></label>`).join('')}
    </div>
    <div class="modal-actions">
      <button type="button" data-close>Vazgeç</button>
      <button type="submit" class="primary">Yazmaya başla</button>
    </div>`, {
    onSubmit: (f) => { openEssay(store.createEssay(new FormData(f).get('task')).id); },
  });
}

let essaySaveTimer = null;
function openEssay(id) {
  const e = store.getEssay(id);
  if (!e) return showEssays();
  leaveStudy();
  state.view = 'essay';
  state.essayId = id;
  document.body.classList.remove('menu-open');
  renderSidebar();
  setTitle(essayTitle(e));
  main.innerHTML = `
    <div class="page essay-page">
      <header class="deck-head">
        <button class="icon-btn head-btn" data-act="essays" title="Yazılarıma dön (Esc)" aria-label="Yazılarıma dön">${ICON.back.replace(/width="16" height="16"[^>]*/, '')}</button>
        <div class="deck-title"><input id="es-title" class="es-title" placeholder="Başlık (isteğe bağlı)" maxlength="200" value="${esc(e.title)}"></div>
        <div class="menu-wrap">
          <button class="icon-btn head-btn" data-act="deck-menu" title="Yazı işlemleri" aria-label="Yazı işlemleri" aria-haspopup="menu">${ICON.gear}</button>
          <div class="menu-pop hidden" id="deck-menu" role="menu">
            <button role="menuitem" data-act="essay-copy">${ICON.edit}<span>Metni kopyala</span></button>
            <button role="menuitem" data-act="essay-export">${ICON.download}<span>Metin dosyası olarak indir</span></button>
            <hr>
            <button role="menuitem" class="danger" data-act="essay-delete">${ICON.trash}<span>Yazıyı sil</span></button>
          </div>
        </div>
      </header>
      <div class="es-toolbar">
        <select id="es-task" aria-label="Görev türü">${Object.entries(ESSAY_TASKS).map(([k, t]) => `<option value="${k}" ${k === e.task ? 'selected' : ''}>${esc(t.label)}</option>`).join('')}</select>
        <button type="button" data-act="essay-timer" id="es-timer-btn"></button>
        <select id="es-deck" title="Önerilerde kullanılacak kelime destesi" aria-label="Önerilerde kullanılacak kelime destesi">${essayDeckOptions()}</select>
        <span class="spacer"></span>
        <button type="button" class="ai-btn" data-act="essay-report" id="es-report-btn">${ic('grad')} IELTS analizi</button>
      </div>
      <div class="es-toggles" role="group" aria-label="Yazarken gösterilecekler">
        <label class="es-toggle" title="Üstteki canlı kelime sayacı ve hedef çubuğu"><input type="checkbox" id="es-counter-on" ${prefs.essayCounter !== false ? 'checked' : ''}><span>Kelime sayacı</span></label>
        <label class="es-toggle" title="Sorudan kopya, dolgu kelimeleri ve tekrar eden kelimeler"><input type="checkbox" id="es-tips-on" ${prefs.essayTips !== false ? 'checked' : ''}><span>Öneriler</span></label>
        <label class="es-toggle" title="Destendeki kelimelerin eş anlamlılarını yazında bulup o kelimeyi önerir"><input type="checkbox" id="es-vocab-on" ${prefs.essayVocab !== false ? 'checked' : ''}><span>Deste kelimeleri</span></label>
        <label class="es-toggle" title="Yazarken dilbilgisi ve yazım hatalarını işaretler (LanguageTool)"><input type="checkbox" id="es-grammar-on" ${prefs.essayGrammar !== false ? 'checked' : ''}><span>Canlı dilbilgisi</span></label>
        <label class="es-toggle" title="Tarayıcının kırmızı yazım altı çizgisi (sınavda yoktur)"><input type="checkbox" id="es-spell" ${prefs.essaySpell ? 'checked' : ''}><span>Yazım denetimi</span></label>
      </div>
      <section class="es-prompt-box ${e.prompt ? '' : 'editing'} ${e.prompt && prefs.essayPromptHidden ? 'collapsed' : ''}" id="es-prompt-box">
        <div class="es-prompt-head">
          <button type="button" class="es-prompt-title" data-pa="collapse" title="Gizle / göster"><span class="chev">▾</span> Soru / görev metni</button>
          <small class="muted">isteğe bağlı · sorudan kopyalanan kısımlar sayılmaz</small>
          <span class="spacer"></span>
          <button type="button" class="es-prompt-btn pa-img" data-pa="image" title="Grafik, tablo ya da diyagram görseli ekle (yapıştırmak için Ctrl+V)">${ic('image')} Görsel ekle</button>
          <button type="button" class="es-prompt-btn pa-img" data-pa="image-paste" title="Kopyaladığın görseli yapıştır (bilgisayarda Ctrl+V de olur)">${ic('clipboard')} Yapıştır</button>
          <button type="button" class="es-prompt-btn pa-edit" data-pa="edit">Düzenle</button>
          <button type="button" class="primary es-prompt-btn pa-done" data-pa="done">Bitti</button>
        </div>
        <div class="es-prompt-view" id="es-prompt-view" title="Düzenlemek için çift tıkla"></div>
        <textarea id="es-prompt" class="es-prompt-input" rows="3" maxlength="5000"
          placeholder="IELTS sorusunu buraya yapıştır, sonra “Bitti”ye bas…">${esc(e.prompt)}</textarea>
        <div class="es-figure" id="es-figure"></div>
        <input type="file" id="es-image-input" accept="image/*" hidden>
      </section>
      <div class="es-status" id="es-status"></div>
      <div class="es-editor">
        <div class="es-backdrop es-text" id="es-backdrop" aria-hidden="true"></div>
        <textarea id="es-body" class="es-body es-text" lang="en" spellcheck="${prefs.essaySpell ? 'true' : 'false'}" autocapitalize="sentences"
          placeholder="Yazmaya başla… Paragraflar arasında bir satır boşluk bırak.">${esc(e.body)}</textarea>
      </div>
      <div class="es-grammar" id="es-grammar"></div>
      <div class="es-vocab" id="es-vocab"></div>
      <div class="es-insights" id="es-insights"></div>
      <div id="es-report"></div>
    </div>`;

  const body = $('#es-body');
  const title = $('#es-title');
  const prompt = $('#es-prompt');
  const task = $('#es-task');
  let saved = true;
  const save = () => {
    clearTimeout(essaySaveTimer);
    const a = analyzeEssay(body.value, prompt.value);
    store.saveEssay(id, { title: title.value, prompt: prompt.value, body: body.value, task: task.value, words: a.words });
    saved = true;
    renderEssayStatus(a, task.value, saved);
  };
  const changed = () => {
    saved = false;
    renderEssayStatus(analyzeEssay(body.value, prompt.value), task.value, saved);
    clearTimeout(essaySaveTimer);
    essaySaveTimer = setTimeout(save, 600);
  };
  for (const el of [body, title, prompt]) el.addEventListener('input', changed);
  body.addEventListener('input', () => { autoGrow(body); renderGrammar(); scheduleGrammar(); });
  // Soru metni: düzenlerken kutu, bitince okunaklı metin olarak gösterilir
  const promptBox = $('#es-prompt-box');
  const renderPromptView = () => {
    const v = prompt.value.trim();
    promptBox.classList.toggle('empty', !v);
    $('#es-prompt-view').innerHTML = v
      ? v.split(/\n\s*\n/).filter(Boolean).map((p) => `<p>${esc(p.trim()).replace(/\n/g, '<br>')}</p>`).join('')
      : '<p class="es-prompt-empty">+ Soruyu eklemek için dokun (isteğe bağlı)</p>';
  };
  const setPromptEditing = (on, focus = true) => {
    promptBox.classList.toggle('editing', on);
    if (on) {
      promptBox.classList.remove('collapsed');
      autoGrow(prompt);
      if (focus) prompt.focus();
    } else {
      renderPromptView();
      renderFigDock();
    }
  };
  renderPromptView();
  prompt.addEventListener('input', () => autoGrow(prompt));
  // Kutudan çıkınca (ör. yazı alanına geçince) okuma görünümüne dön. Uygulama arka plana geçtiğinde
  // (soruyu başka uygulamadan kopyalarken) de odak kaybolur; o durumda kutu açık kalır.
  prompt.addEventListener('blur', (ev) => {
    if (ev.relatedTarget?.closest?.('#es-prompt-box')) return;
    setTimeout(() => {
      if (document.hidden || !document.hasFocus()) return;
      if (promptBox.contains(document.activeElement)) return;
      setPromptEditing(false);
    }, 0);
  });
  $('#es-prompt-view').addEventListener('dblclick', () => setPromptEditing(true));
  $('#es-prompt-view').addEventListener('click', () => { if (!prompt.value.trim()) setPromptEditing(true); });
  promptBox.addEventListener('click', (ev) => {
    const act = ev.target.closest('[data-pa]')?.dataset.pa;
    if (act === 'edit') setPromptEditing(true);
    else if (act === 'image') $('#es-image-input').click();
    else if (act === 'image-paste') guard(() => pasteEssayImage(id));
    else if (act === 'image-remove') {
      confirmBox('Görsel bu yazıdan kaldırılacak.', { ok: 'Kaldır', danger: true }).then((yes) => {
        if (yes) { store.setEssayImage(id, ''); renderEssayImage(id); }
      });
    } else if (act === 'fig-show') { prefs.figHidden = false; savePrefs(); renderFigDock(); }
    else if (act === 'done') { setPromptEditing(false); body.focus(); }
    else if (act === 'collapse' && !promptBox.classList.contains('editing')) {
      promptBox.classList.toggle('collapsed');
      prefs.essayPromptHidden = promptBox.classList.contains('collapsed');
      savePrefs();
    }
  });

  // Kelime sayacı ve öneriler ayrı ayrı açılıp kapatılır; tercih cihazda hatırlanır
  $('#es-deck').addEventListener('change', (ev) => {
    prefs.essayDeck = ev.target.value;
    savePrefs();
    renderEssayStatus(analyzeEssay(body.value, prompt.value), task.value, saved);
  });
  for (const [boxId, key] of [['es-counter-on', 'essayCounter'], ['es-tips-on', 'essayTips'], ['es-vocab-on', 'essayVocab']]) {
    $(`#${boxId}`).addEventListener('change', (ev) => {
      prefs[key] = ev.target.checked;
      savePrefs();
      renderEssayStatus(analyzeEssay(body.value, prompt.value), task.value, saved);
    });
  }
  $('#es-grammar-on').addEventListener('change', (ev) => {
    prefs.essayGrammar = ev.target.checked;
    savePrefs();
    grammar.matches = [];
    renderGrammar();
    if (ev.target.checked) scheduleGrammar(true);
  });
  task.addEventListener('change', () => { save(); renderEssayTimerBtn(); renderEssayImage(id); });
  // Görsel: dosyadan seç ya da ekran görüntüsünü yapıştır (Ctrl+V)
  $('#es-image-input').addEventListener('change', (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (file) guard(() => attachEssayImage(id, file));
  });
  renderEssayImage(id);
  title.addEventListener('change', () => setTitle(essayTitle(store.getEssay(id))));
  $('#es-spell').addEventListener('change', (ev) => {
    prefs.essaySpell = ev.target.checked;
    savePrefs();
    body.spellcheck = ev.target.checked;
    body.blur();
    body.focus();
  });
  // Sayfadan çıkarken bekleyen kaydı hemen yaz
  state.flushEssay = () => { if (!saved && store.getEssay(id)) save(); };
  renderEssayStatus(analyzeEssay(body.value, prompt.value), task.value, true);
  renderEssayTimerBtn();
  autoGrow(body);
  // Genişlik değişince (görsel paneli açılıp kapanınca, pencere boyutu) yükseklik yeniden hesaplanır
  let bodyWidth = body.clientWidth;
  new ResizeObserver(() => {
    if (body.clientWidth === bodyWidth) return;
    bodyWidth = body.clientWidth;
    autoGrow(body);
    renderGrammar();
  }).observe(body);
  grammar.matches = [];
  grammar.ignored = new Set();
  renderGrammar();
  scheduleGrammar(true);
  renderEssayReport();
  if (!isMobile()) body.focus();
}

/** Soru kutusundaki görsel satırı ve "Görsel ekle" düğmesi (Academic Task 1'de ya da görsel varken görünür).
 *  Görselin kendisi yazarken hep görünsün diye bilgisayarda sağdaki panelde, telefonda yüzen pencerede durur. */
function renderEssayImage(id, force = false) {
  const box = $('#es-figure');
  if (!box) return;
  const data = store.getEssayImage(id);
  const task = $('#es-task')?.value;
  for (const b of $$('.es-prompt-head [data-pa=image], .es-prompt-head [data-pa=image-paste]')) b.classList.toggle('hidden', !!data || (task !== 'task1' && task !== 'free'));
  const sig = String(data.length) + data.slice(-32) + figMode();
  if (!force && box.dataset.src === sig) return; // aynı görsel
  box.dataset.src = sig;
  box.innerHTML = data
    ? `<div class="es-fig-away">
         <span>${ic('image')} Görsel ${figMode() === 'side' ? 'sağdaki panelde' : 'yüzen pencerede'}</span>
         <button type="button" class="ghost" data-pa="fig-show">Göster</button>
         <button type="button" class="ghost" data-pa="image">Değiştir</button>
         <button type="button" class="ghost" data-pa="image-paste" title="Kopyaladığın görselle değiştir (Ctrl+V)">${ic('clipboard')} Yapıştır</button>
         <button type="button" class="ghost danger-ghost" data-pa="image-remove">Kaldır</button>
       </div>`
    : '';
  renderFigDock();
}

/* ---- görsel yazarken hep görünsün: bilgisayarda sağda sabit panel, telefonda yüzen pencere */

const figMode = () => (isMobile() ? 'float' : 'side');
const figPanelWidth = () => Math.round(Math.min(640, Math.max(380, innerWidth * 0.4))); // ekranın ~%40'ı; yazıya yer kalsın

/** Yazı sayfası dışında paneli kaldırır (görünüm her değiştiğinde çağrılır). */
function checkFigDock() {
  if (state.view !== 'essay' && ($('#fig-dock') || document.body.classList.contains('fig-side-on'))) renderFigDock();
}

function renderFigDock() {
  const id = state.essayId;
  const data = state.view === 'essay' && id ? store.getEssayImage(id) : '';
  const mode = figMode();
  const hidden = !!data && !!prefs.figHidden;
  document.body.classList.toggle('fig-side-on', !!data && mode === 'side' && !hidden);
  $('.es-fig-away [data-pa=fig-show]')?.classList.toggle('hidden', !hidden);
  let dock = $('#fig-dock');
  if (!data) { dock?.remove(); return; }
  if (!dock) {
    dock = document.createElement('div');
    dock.id = 'fig-dock';
    document.body.append(dock);
    setupFigDock(dock);
  }
  const prompt = store.getEssay(id)?.prompt?.trim() || '';
  dock.className = `fig-dock ${mode}${hidden ? ' closed' : ''}`;
  dock.innerHTML = hidden
    ? `<button type="button" class="fd-tab" data-fd="show" title="Görseli göster">${ic('image')} Görsel</button>`
    : `<div class="fd-bar" data-fd="drag">
        <span class="fd-title">${ic('image')} Görev görseli</span>
        <button type="button" data-fd="hide" title="Gizle" aria-label="Görseli gizle">${mode === 'side' ? '⇥' : '–'}</button>
      </div>
      <div class="fd-body">
        <img src="${data}" alt="Görev görseli" draggable="false">
        ${mode === 'side' && prompt ? `<div class="fd-prompt">${esc(prompt).replace(/\n/g, '<br>')}</div>` : ''}
      </div>
`;
  $('img', dock)?.addEventListener('load', () => applyFigDock(dock));
  applyFigDock(dock);
}

/** Paneli/pencereyi yerleştirir; ekranın dışına taşmasını önler. */
function applyFigDock(dock = $('#fig-dock')) {
  if (!dock) return;
  if (dock.classList.contains('side') !== (figMode() === 'side')) { renderEssayImage(state.essayId, true); return; } // ekran genişliği değişti
  if (dock.classList.contains('side')) {
    document.documentElement.style.setProperty('--fig-side-w', `${figPanelWidth()}px`);
    return;
  }
  if (dock.classList.contains('closed')) { Object.assign(dock.style, { left: '', top: '', width: '' }); return; }
  const vw = innerWidth;
  const vh = innerHeight;
  const w = Math.round(Math.min(vw - 16, Math.max(200, vw * 0.62)));
  dock.style.width = `${w}px`;
  const f = prefs.figFloat || {};
  const h = dock.offsetHeight;
  const x = Math.min(vw - w - 8, Math.max(8, f.x ?? vw - w - 8));
  const y = Math.min(vh - Math.min(h, 60) - 8, Math.max(8, f.y ?? 64));
  Object.assign(dock.style, { left: `${x}px`, top: `${y}px` });
}

function setupFigDock(dock) {
  dock.addEventListener('click', (e) => {
    const act = e.target.closest('button[data-fd]')?.dataset.fd;
    if (act !== 'hide' && act !== 'show') return;
    prefs.figHidden = act === 'hide';
    savePrefs();
    renderFigDock();
  });
  dock.addEventListener('dragstart', (e) => e.preventDefault());
  // Yüzen pencere (telefon): üst çubuğundan taşınır
  dock.addEventListener('pointerdown', (e) => {
    const act = e.target.closest('[data-fd]')?.dataset.fd;
    if (e.button !== 0 || e.target.closest('button')) return;
    if (dock.classList.contains('side') || act !== 'drag') return;
    e.preventDefault();
    const sx = e.clientX;
    const sy = e.clientY;
    const r = dock.getBoundingClientRect();
    dock.setPointerCapture(e.pointerId);
    dock.classList.add('moving');
    const move = (ev) => {
      prefs.figFloat = { x: r.left + ev.clientX - sx, y: r.top + ev.clientY - sy };
      applyFigDock(dock);
    };
    const up = () => {
      dock.removeEventListener('pointermove', move);
      dock.removeEventListener('pointerup', up);
      dock.removeEventListener('pointercancel', up);
      dock.classList.remove('moving');
      savePrefs();
    };
    dock.addEventListener('pointermove', move);
    dock.addEventListener('pointerup', up);
    dock.addEventListener('pointercancel', up);
  });
}
addEventListener('resize', () => applyFigDock());
matchMedia('(max-width: 760px)').addEventListener('change', () => applyFigDock());

/** Yapay zekâya gidecek kopya: JPEG, küçük boyut (görüntü servisleri büyük gömülü görselleri reddedebilir). */
async function imageForAi(data) {
  const img = await new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => rej(new Error('Görsel açılamadı.'));
    i.src = data;
  });
  let out = '';
  // Grafik okumak için 1024 px yeter; küçük görsel modele daha hızlı işlenir
  for (const [side, q] of [[1024, 0.85], [896, 0.8], [768, 0.72], [640, 0.65]]) {
    const scale = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * scale));
    c.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    out = c.toDataURL('image/jpeg', q);
    if (out.length <= 150_000) break;
  }
  return out.length <= 400_000 ? out : '';
}

/** Görseli küçültüp sıkıştırır (en uzun kenar 1600 px) ve yazıya ekler. */
async function attachEssayImage(id, file) {
  if (!file.type.startsWith('image/')) throw new Error('Lütfen bir görsel dosyası seç.');
  if (file.size > 25 * 1024 * 1024) throw new Error('Görsel 25 MB’tan büyük olamaz.');
  let bmp;
  try { bmp = await createImageBitmap(file); } catch {
    bmp = await new Promise((res, rej) => {
      const img = new Image();
      img.onload = () => res(img);
      img.onerror = () => rej(new Error('Görsel açılamadı. Başka bir dosya dene.'));
      img.src = URL.createObjectURL(file);
    });
  }
  const encode = (maxSide, q) => {
    const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * scale));
    c.height = Math.max(1, Math.round(bmp.height * scale));
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; // saydam PNG'ler (grafikler) beyaz zeminde kalsın
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    const webp = c.toDataURL('image/webp', q);
    return webp.startsWith('data:image/webp') ? webp : c.toDataURL('image/jpeg', q);
  };
  let data = encode(1600, 0.85);
  if (data.length > 1_500_000) data = encode(1200, 0.75);
  if (data.length > 2_700_000) throw new Error('Görsel çok büyük. Daha küçük bir görsel dene.');
  store.setEssayImage(id, data);
  prefs.figHidden = false;
  savePrefs();
  if (state.view === 'essay' && state.essayId === id) renderEssayImage(id, true);
  toast('Görsel eklendi.', 'success', 1500);
}

/** Panodaki görseli bul (yapıştırma olayı ya da sürükle-bırak verisinden). */
function imageFromTransfer(dt) {
  const files = [...(dt?.files || [])];
  const items = [...(dt?.items || [])].filter((i) => i.kind === 'file').map((i) => i.getAsFile()).filter(Boolean);
  return [...files, ...items].find((f) => f.type.startsWith('image/')) || null;
}

/** "Yapıştır" düğmesi: panoyu doğrudan okur (izin isteyebilir). */
async function pasteEssayImage(id) {
  let items;
  try { items = await navigator.clipboard.read(); } catch {
    throw new Error(isMobile()
      ? 'Panoya erişilemedi. Görseli kaydedip “Görsel ekle” ile seçebilirsin.'
      : 'Panoya erişilemedi. Görseli kopyaladıktan sonra Ctrl+V tuşlarına bas.');
  }
  for (const item of items) {
    const type = item.types.find((t) => t.startsWith('image/'));
    if (type) {
      const blob = await item.getType(type);
      return attachEssayImage(id, new File([blob], 'pano', { type }));
    }
  }
  throw new Error('Panoda görsel yok. Önce bir görseli kopyala (sağ tık › Resmi kopyala ya da ekran görüntüsü).');
}

// Yazı sayfasında Ctrl+V: panoda görsel varsa (yazı alanındayken bile) yazının görseli olur.
// Panoda metin varsa normal yapıştırma olur.
document.addEventListener('paste', (ev) => {
  if (state.view !== 'essay' || modalOpen()) return;
  const file = imageFromTransfer(ev.clipboardData);
  if (!file) return;
  ev.preventDefault();
  const id = state.essayId;
  const replace = !!store.getEssayImage(id);
  guard(async () => {
    if (replace && !(await confirmBox('Yazının mevcut görseli yapıştırdığınla değiştirilsin mi?', { ok: 'Değiştir', title: 'Görseli değiştir' }))) return;
    await attachEssayImage(id, file);
  });
});

function renderEssayTimerBtn() {
  const btn = $('#es-timer-btn');
  if (!btn) return;
  const t = ESSAY_TASKS[$('#es-task').value];
  btn.classList.toggle('hidden', !t.minutes);
  btn.innerHTML = timer.status === 'idle' ? `${ic('timer')} ${t.minutes} dk sınav süresi başlat` : `${ic('timer')} Sayaç: ${fmtClock(timerRemaining())}`;
}

function renderEssayStatus(a, taskKey, saved) {
  const t = ESSAY_TASKS[taskKey] || ESSAY_TASKS.free;
  const n = a.net;
  const pct = t.min ? Math.min(100, (n / t.min) * 100) : 0;
  const level = !t.min ? 'free' : n < t.min ? 'short' : t.max && n > t.max + 60 ? 'long' : 'ok';
  const hint = !t.min ? '' : level === 'short' ? `${t.min - n} kelime daha` : level === 'long' ? 'Uzun: zaman ve hata riski' : `Hedefe ulaştın ${ic('check')}`;
  const showCounter = prefs.essayCounter !== false;
  $('#es-status').classList.toggle('es-status-min', !showCounter);
  $('#es-status').innerHTML = !showCounter ? `
    <div class="es-meta"><span class="muted">Kelime sayacı gizli</span><span id="es-grammar-state"></span>
      <span class="muted">${saved ? `${ic('check')} Kaydedildi` : 'Kaydediliyor…'}</span></div>` : `
    <div class="es-count es-${level}">
      <b>${n}</b><span>${t.min ? ` / ${t.min}` : ''} kelime</span>
      ${a.copied.count ? `<small title="Sorudan kopyalanmış görünen kelimeler sayılmaz">(${a.words} − ${a.copied.count} kopya)</small>` : ''}
    </div>
    ${t.min ? `<div class="es-bar es-${level}"><span style="width:${pct}%"></span></div>` : ''}
    <div class="es-meta">
      ${hint ? `<span class="es-hint es-${level}">${hint}</span>` : ''}
      <span>${a.paragraphs} paragraf · ${a.sentences} cümle</span>
      <span id="es-grammar-state"></span>
      <span class="muted">${saved ? `${ic('check')} Kaydedildi` : 'Kaydediliyor…'}</span>
    </div>`;
  const tips = [];
  if (a.copied.count) {
    tips.push(`<div class="es-tip warn"><b>Sorudan kopyalanmış görünen ${a.copied.count} kelime sayılmaz.</b> Soruyu kendi cümlelerinle yeniden ifade et (paraphrase):
      ${a.copied.phrases.slice(0, 3).map((p) => `<q>${esc(p)}</q>`).join(' ')}</div>`);
  }
  if (a.fillers.length) {
    tips.push(`<div class="es-tip"><b>Dolgu kelimeleri</b> (sayılır ama puana katkı yapmaz): ${a.fillers.map(([f, c]) => `<span class="chip">${esc(f)} ×${c}</span>`).join(' ')}</div>`);
  }
  if (a.repeated.length) {
    tips.push(`<div class="es-tip"><b>Çok tekrar edilenler</b> (eş anlamlılarla çeşitlendir): ${a.repeated.map(([w, c]) => `<span class="chip">${esc(w)} ×${c}</span>`).join(' ')}</div>`);
  }
  $('#es-insights').innerHTML = prefs.essayTips !== false ? tips.join('') : '';
  renderVocabHints();
  setGrammarState(grammar.state);
}

/* ---- canlı dilbilgisi denetimi (LanguageTool) */

const LT_URL = 'https://api.languagetool.org/v2/check';
const LT_MIN_GAP = 3500; // ücretsiz API: dakikada ~20 istek
const grammar = { matches: [], ignored: new Set(), timer: null, last: 0, seq: 0, state: '' };
const grammarOn = () => prefs.essayGrammar !== false;

function autoGrow(el) {
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight + 2}px`;
}

function scheduleGrammar(now = false) {
  clearTimeout(grammar.timer);
  if (!grammarOn() || !$('#es-body')) return;
  grammar.timer = setTimeout(runGrammar, now ? 0 : 1500);
}

async function runGrammar() {
  const body = $('#es-body');
  if (!body || !grammarOn()) return;
  const text = body.value;
  if (!text.trim()) { grammar.matches = []; setGrammarState(''); renderGrammar(); return; }
  if (!navigator.onLine) { setGrammarState('offline'); return; }
  if (text.length > 18000) { setGrammarState('long'); return; }
  const wait = LT_MIN_GAP - (Date.now() - grammar.last);
  if (wait > 0) { grammar.timer = setTimeout(runGrammar, wait); return; }
  grammar.last = Date.now();
  const seq = ++grammar.seq;
  setGrammarState('checking');
  try {
    const res = await fetch(LT_URL, { method: 'POST', body: new URLSearchParams({ text, language: 'en-GB', level: 'default' }) });
    if (res.status === 429) { setGrammarState('limit'); grammar.timer = setTimeout(runGrammar, 30_000); return; }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (seq !== grammar.seq || !$('#es-body')) return; // bu arada yeni bir denetim başladı
    grammar.matches = (data.matches || []).map((m) => ({
      offset: m.offset, length: m.length, text: text.substr(m.offset, m.length),
      message: m.message, replacements: (m.replacements || []).slice(0, 3).map((r) => r.value),
      type: m.rule?.issueType === 'misspelling' ? 'spelling' : ['style', 'typographical', 'whitespace'].includes(m.rule?.issueType) ? 'style' : 'grammar',
      rule: m.rule?.id || '',
    })).filter((m) => m.length > 0);
    setGrammarState('ok');
  } catch (e) {
    console.warn('Dilbilgisi denetimi yapılamadı', e);
    setGrammarState('error');
  }
  renderGrammar();
}

// Metin değiştiyse eski konumlar kayar: sadece hâlâ aynı yerde duran ve yoksayılmayan uyarıları göster
function liveMatches() {
  const text = $('#es-body')?.value || '';
  return grammar.matches.filter((m) => text.substr(m.offset, m.length) === m.text && !grammar.ignored.has(`${m.rule}|${m.text}`));
}

function setGrammarState(st) {
  grammar.state = st;
  const el = $('#es-grammar-state');
  if (!el) return;
  const n = liveMatches().length;
  el.className = `es-gstate ${st === 'ok' && n ? 'has' : ''}`;
  el.innerHTML = !grammarOn() ? '' : {
    checking: 'Dilbilgisi denetleniyor…',
    ok: n ? `${n} dilbilgisi uyarısı` : `Dilbilgisi ${ic('check', 'tamam')}`,
    offline: 'Dilbilgisi: çevrimdışı',
    limit: 'Dilbilgisi: kısa bir mola (sınır)',
    error: 'Dilbilgisi denetlenemedi',
    long: 'Dilbilgisi: metin çok uzun',
  }[st] || '';
}

const LT_LABEL = { spelling: 'Yazım', grammar: 'Dilbilgisi', style: 'Üslup' };

function renderGrammar() {
  const body = $('#es-body');
  const back = $('#es-backdrop');
  const panel = $('#es-grammar');
  if (!body || !back || !panel) return;
  const text = body.value;
  const list = grammarOn() ? liveMatches().sort((a, b) => a.offset - b.offset) : [];
  // Arka katman: metnin şeffaf kopyası, hatalı kısımlar dalgalı çizgiyle
  let html = '';
  let pos = 0;
  for (const m of list) {
    if (m.offset < pos) continue;
    html += esc(text.slice(pos, m.offset)) + `<mark class="lt-${m.type}">${esc(m.text)}</mark>`;
    pos = m.offset + m.length;
  }
  back.innerHTML = `${html}${esc(text.slice(pos))}\n`;
  setGrammarState(grammar.state);
  panel.innerHTML = list.length ? `
    <div class="es-tip lt-list"><b>Dilbilgisi ve yazım uyarıları</b>
      ${list.slice(0, 30).map((m) => {
        const i = grammar.matches.indexOf(m);
        const before = text.slice(Math.max(0, m.offset - 30), m.offset);
        const after = text.slice(m.offset + m.length, m.offset + m.length + 30);
        return `<div class="lt-item">
          <button type="button" class="lt-ctx" data-act="lt-goto" data-i="${i}" title="Metinde göster">
            <span class="lt-tag lt-${m.type}">${LT_LABEL[m.type]}</span>
            …${esc(before)}<mark class="lt-${m.type}">${esc(m.text)}</mark>${esc(after)}…</button>
          <div class="lt-msg">${esc(m.message)}</div>
          <div class="lt-acts">${m.replacements.map((r, k) => `<button type="button" class="lt-fix" data-act="lt-fix" data-i="${i}" data-r="${k}">${esc(r) || '(sil)'}</button>`).join('')}
            <button type="button" class="ghost lt-ign" data-act="lt-ignore" data-i="${i}">Yoksay</button></div>
        </div>`;
      }).join('')}
    </div>` : '';
}

function grammarGoto(i) {
  const m = grammar.matches[i];
  if (m) selectInEssay(m.offset, m.length);
}

/** Yazı alanında bir aralığı seçer ve ekranın ortasına getirir. */
function selectInEssay(offset, length) {
  const body = $('#es-body');
  if (!body) return;
  body.focus();
  body.setSelectionRange(offset, offset + length);
  const m = { offset };
  // Seçili yeri ekranın ortasına getir (alan kendi kendine büyüdüğü için sayfa kayar)
  const before = body.value.slice(0, m.offset).split('\n').length;
  const lineH = parseFloat(getComputedStyle(body).lineHeight) || 28;
  main.scrollTo({ top: body.offsetTop + before * lineH - main.clientHeight / 2, behavior: 'smooth' });
}

function grammarFix(i, k) {
  const m = grammar.matches[i];
  const body = $('#es-body');
  if (!m || !body || body.value.substr(m.offset, m.length) !== m.text) return;
  const rep = m.replacements[k] ?? '';
  body.setRangeText(rep, m.offset, m.offset + m.length, 'end');
  // Sonraki uyarıların konumunu kaydır; asıl güncel liste bir sonraki denetimde gelir
  const delta = rep.length - m.length;
  grammar.matches = grammar.matches.filter((x) => x !== m).map((x) => (x.offset > m.offset ? { ...x, offset: x.offset + delta } : x));
  body.dispatchEvent(new Event('input'));
}

/* ---- deste kelimeleri: yazıda kullanılabilecek, çalıştığın kelimeler */

function defaultEssayDeck() {
  const en = state.decks.filter((d) => d.language === 'en');
  return en.length > 1 ? 'all' : en[0]?.id || state.decks[0]?.id || '';
}
const essayDeckSel = () => {
  const v = prefs.essayDeck ?? defaultEssayDeck();
  return v === '' || v === 'all' || deckById(v) ? v : defaultEssayDeck();
};
function essayDeckOptions() {
  const sel = essayDeckSel();
  const en = state.decks.filter((d) => d.language === 'en');
  return `<option value="" ${sel === '' ? 'selected' : ''}>Deste seçilmedi</option>
    ${en.length > 1 ? `<option value="all" ${sel === 'all' ? 'selected' : ''}>Tüm İngilizce desteler</option>` : ''}
    ${state.decks.map((d) => `<option value="${d.id}" ${sel === d.id ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}`;
}

let vocabCache = { key: '', entries: [] };
/** Seçili destenin kartlarından: kelimenin kendisi ve eş anlamlıları için aranacak kalıplar. */
function vocabEntries() {
  const sel = essayDeckSel();
  const decks = sel === 'all' ? state.decks.filter((d) => d.language === 'en') : state.decks.filter((d) => d.id === sel);
  const key = `${sel}|${decks.map((d) => `${d.id}:${d.total}`).join(',')}|${store.getMeta().cursors?.cards || ''}`;
  if (vocabCache.key === key) return vocabCache.entries;
  const entries = [];
  for (const d of decks) {
    for (const c of store.listCards(d.id, '', Infinity).cards) {
      const forms = wordForms(c.word);
      if (!forms.length) continue;
      const own = new Set(forms.map((f) => f.toLowerCase()));
      entries.push({
        word: c.word,
        translation: c.translation,
        // hâlâ öğrendiğin kelimeler önce önerilir
        learning: c.state !== 2 || c.ivl < 21,
        usedRe: new RegExp(`(?<![\\p{L}])(?:${forms.map(reEsc).join('|')})\\p{L}*`, 'iu'),
        syns: (c.synonyms || [])
          .filter((x) => x.length > 2 && x.split(/\s+/).length <= 3 && !own.has(x.toLowerCase()))
          .map((x) => ({ s: x, re: new RegExp(`(?<![\\p{L}])${reEsc(x)}(?:s|es|d|ed|ing)?(?![\\p{L}])`, 'giu') })),
      });
    }
  }
  vocabCache = { key, entries };
  return entries;
}

/** Yazıda kullanılan deste kelimeleri ve eş anlamlısı yazılmış (yerine deste kelimesi önerilebilecek) yerler. */
function analyzeVocab(body) {
  const entries = vocabEntries();
  if (!entries.length) return null;
  const used = [];
  const swaps = [];
  for (const e of entries) {
    if (e.usedRe.test(body)) { used.push(e); continue; }
    const hits = [];
    for (const { s: syn, re } of e.syns) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(body))) hits.push({ syn, offset: m.index, length: m[0].length, text: m[0] });
    }
    if (hits.length) swaps.push({ ...e, hits: hits.sort((a, b) => a.offset - b.offset) });
  }
  swaps.sort((a, b) => (b.learning - a.learning) || (b.hits.length - a.hits.length));
  return { used, swaps: swaps.slice(0, 10) };
}

function renderVocabHints() {
  const box = $('#es-vocab');
  const body = $('#es-body');
  if (!box || !body) return;
  const sel = essayDeckSel();
  if (prefs.essayVocab === false || !body.value.trim() || !sel) { box.innerHTML = ''; return; }
  const v = analyzeVocab(body.value);
  if (!v) { box.innerHTML = ''; return; }
  const deckName = sel === 'all' ? 'İngilizce destelerin' : deckById(sel)?.name || '';
  box.innerHTML = `
    <div class="es-tip vocab">
      <b>${ic('book')} Destendeki kelimeler</b> <span class="muted">· ${esc(deckName)}</span>
      ${v.used.length ? `<div class="vc-used">Bu yazıda kullandıkların: ${v.used.slice(0, 12).map((e) => `<span class="chip vc-ok">${ic('check')} ${esc(e.word)}</span>`).join(' ')}</div>` : ''}
      ${v.swaps.length ? `<div class="vc-head muted">Şu kelimelerin yerine çalıştığın kelimeyi kullanabilirsin:</div>
        <div class="vc-list">${v.swaps.map((sw) => `
          <div class="vc-item">
            <button type="button" class="vc-from" data-act="vc-goto" data-o="${sw.hits[0].offset}" data-l="${sw.hits[0].length}" title="Metinde göster">“${esc(sw.hits[0].text)}”${sw.hits.length > 1 ? ` ×${sw.hits.length}` : ''}</button>
            <span class="vc-arrow">→</span>
            <b class="vc-to">${esc(sw.word)}</b>
            ${sw.translation ? `<span class="muted vc-tr">${esc(sw.translation)}</span>` : ''}
            ${sw.learning ? '<span class="vc-tag">öğreniyorsun</span>' : ''}
          </div>`).join('')}</div>`
        : `<div class="muted vc-head">${v.used.length ? 'Harika! ' : ''}Yazdıkça, destendeki kelimelerin eş anlamlılarını kullandığın yerlerde burada öneri çıkar. Daha fazlası için ${ic('grad')} IELTS analizi.</div>`}
    </div>`;
}

/** Yapay zekâ analizi için hedef kelimeler: önce hâlâ öğrenilenler (en fazla 80). */
function essayTargetWords() {
  if (prefs.essayVocab === false || !essayDeckSel()) return [];
  return [...vocabEntries()].sort((a, b) => b.learning - a.learning).slice(0, 80)
    .map((e) => ({ word: e.word, translation: e.translation || '' }));
}

/* ---- IELTS analiz raporu (yapay zekâ) */

const CRITERIA = (taskName) => [
  ['task', taskName, taskName === 'Task Achievement' ? 'Görevi karşılama' : 'Soruya yanıt'],
  ['coherence', 'Coherence & Cohesion', 'Tutarlılık ve bağlantı'],
  ['lexical', 'Lexical Resource', 'Kelime kullanımı'],
  ['grammar', 'Grammatical Range & Accuracy', 'Dilbilgisi çeşitliliği ve doğruluğu'],
];
const ERR_TYPES = { grammar: 'Dilbilgisi', vocabulary: 'Kelime', spelling: 'Yazım', punctuation: 'Noktalama', style: 'Üslup' };

let reportBusy = false;
let reportPhase = `${ic('grad')} Analiz ediliyor…`;

/** Görseli okutur; aynı görsel daha önce okunduysa saklanan sonucu kullanır. Hata olursa analiz görselsiz sürer. */
async function readEssayFigure(id, img) {
  const sig = `${img.length}:${img.slice(-48)}`;
  const cache = prefs.figNotes?.[id];
  if (cache?.sig === sig && cache.notes) return cache;
  reportPhase = `${ic('image')} Görsel okunuyor…`;
  let res;
  try {
    const image = await imageForAi(img);
    res = image ? await sync.aiFigure(image) : { notes: '', error: 'görsel hazırlanamadı' };
  } catch (err) {
    res = { notes: '', error: err.message };
  }
  reportPhase = `${ic('grad')} Analiz ediliyor…`;
  if (res.notes) {
    prefs.figNotes = Object.fromEntries(Object.entries({ ...(prefs.figNotes || {}), [id]: { sig, notes: res.notes, model: res.model } }).slice(-20));
    savePrefs();
  }
  return { sig, notes: res.notes || '', model: res.model || '', error: res.error || '' };
}

/** Bir yazının IELTS raporunu ister ve kaydeder (Task 1'de önce görsel okunur). Deneme sınavı da kullanır. */
async function essayReportFor(id) {
  const e = store.getEssay(id);
  if (!e) throw new Error('Yazı bulunamadı.');
  if (!sync.user()) throw new Error('IELTS analizi için giriş yapman gerekiyor.');
  // Academic Task 1: önce görsel ayrı istekte okunur (aynı görsel için sonuç saklanır), sonra analiz
  const img = e.task === 'task1' ? store.getEssayImage(e.id) : '';
  const figure = img ? await readEssayFigure(e.id, img) : null;
  const report = await sync.aiEssayReport({ task: e.task, prompt: e.prompt, body: e.body, targetWords: essayTargetWords(), figure });
  store.saveEssayReport(e.id, report);
  return report;
}

async function runEssayReport() {
  if (reportBusy) return;
  state.flushEssay?.();
  const e = store.getEssay(state.essayId);
  if (!e) return;
  if (!sync.user()) { toast('IELTS analizi için giriş yapman gerekiyor.', 'info'); return authModal(); }
  const a = analyzeEssay(e.body, e.prompt);
  if (a.words < 30) { toast('Analiz için en az 30 kelime yaz.', 'info'); return; }
  const t = ESSAY_TASKS[e.task] || ESSAY_TASKS.task2;
  if (t.min && a.net < t.min) {
    const ok = await confirmBox(`Yazın ${a.net} kelime; ${t.label} için alt sınır ${t.min}. IELTS'te bu, görev puanını düşürür ve analizde de öyle değerlendirilir. Yine de analiz edilsin mi?`, { ok: 'Analiz et', title: 'Kelime sınırının altında' });
    if (!ok) return;
  }
  reportBusy = true;
  // Analiz uzun sürebilir: arka plandayken bitince sistem bildirimi için (bilgisayarda) izin iste
  if (NativeNotif) NativeNotif.checkPermissions().then((p) => p.display !== 'granted' && NativeNotif.requestPermissions()).catch(() => {});
  else if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
  const started = Date.now();
  const tick = setInterval(() => {
    const btn = $('#es-report-btn');
    if (btn) btn.innerHTML = `${reportPhase} ${Math.round((Date.now() - started) / 1000)} sn`;
  }, 1000);
  reportPhase = `${ic('grad')} Analiz ediliyor…`;
  const btn = $('#es-report-btn');
  if (btn) { btn.disabled = true; btn.innerHTML = reportPhase; }
  const box = $('#es-report');
  if (box) box.innerHTML = `<div class="panel es-report-wait">${ic('grad')} Yazın IELTS ölçütlerine göre değerlendiriliyor. Bu genelde 20-60 saniye sürer; bu sırada yazmaya devam edebilirsin.</div>`;
  try {
    const report = await essayReportFor(e.id);
    const here = state.view === 'essay' && state.essayId === e.id;
    if (here) {
      renderEssayReport();
      $('#es-report')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    notifyReport(e.id, `Tahmini Band ${report.overall.toFixed(1)} · ${essayTitle(store.getEssay(e.id) || e)}`, true, here);
  } catch (err) {
    toast(err.message, 'error', 7000);
    renderEssayReport();
    notifyReport(e.id, err.message, false, false);
  } finally {
    clearInterval(tick);
    reportBusy = false;
    const b = $('#es-report-btn');
    if (b) { b.disabled = false; b.innerHTML = `${ic('grad')} IELTS analizi`; }
  }
}

/**
 * Analiz bitince haber ver: uygulama içinde kalıcı bildirim (hangi ekranda olursan ol),
 * uygulama arka plandaysa sistem bildirimi (bilgisayarda tarayıcı, Android'de bildirim çubuğu).
 */
export function notifyReport(essayId, detail, ok, alreadyHere) {
  $('#report-banner')?.remove();
  const el = document.createElement('div');
  el.id = 'report-banner';
  el.className = `update-banner report-banner ${ok ? '' : 'failed'}`;
  el.innerHTML = `
    <div class="ub-text"><b>${ic('grad')} ${ok ? 'IELTS analizi bitti' : 'IELTS analizi tamamlanamadı'}</b>
      <div class="muted">${esc(detail)}</div></div>
    <div class="ub-actions">
      <button class="ghost" data-rb="close">Kapat</button>
      ${ok && !alreadyHere ? '<button class="primary" data-rb="open">Raporu aç</button>' : ''}
    </div>`;
  el.addEventListener('click', (ev) => {
    const act = ev.target.closest('[data-rb]')?.dataset.rb;
    if (!act) return;
    el.remove();
    if (act === 'open' && store.getEssay(essayId)) {
      openEssay(essayId);
      setTimeout(() => $('#es-report')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 100);
    }
  });
  document.body.append(el);
  // Rapor zaten ekrandaysa bildirim bir süre sonra kendiliğinden kapanır
  if (alreadyHere) setTimeout(() => el.remove(), 9000);

  if (!document.hidden) return;
  const title = ok ? 'IELTS analizi bitti' : 'IELTS analizi tamamlanamadı';
  if (NativeNotif) {
    NativeNotif.schedule({ notifications: [{ id: 4243, title, body: detail, schedule: { at: new Date(Date.now() + 500) } }] }).catch(() => {});
  } else if ('Notification' in window && Notification.permission === 'granted') {
    const n = new Notification(title, { body: detail, icon: 'icons/icon-192.png', tag: 'kelime-report' });
    n.onclick = () => { window.focus(); n.close(); if (ok && store.getEssay(essayId)) openEssay(essayId); };
  }
}

function renderEssayReport() {
  const box = $('#es-report');
  const e = store.getEssay(state.essayId);
  if (!box || !e) return;
  const r = e.report;
  if (!r) { box.innerHTML = ''; return; }
  const changed = (e.edited_at || 0) > (e.report_at || 0);
  const when = new Date((e.report_at || 0) * 1000).toLocaleString('tr-TR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  const bandBar = (b) => `<span class="rp-bar"><span style="width:${(b / 9) * 100}%"></span></span>`;
  const list = (title, items, cls = '') => (items?.length ? `<div class="rp-block ${cls}"><h4>${title}</h4><ul>${items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : '');
  box.innerHTML = `
    <section class="panel es-report">
      <div class="rp-head">
        <div class="rp-band"><b>${r.overall.toFixed(1)}</b><span>/ 9</span></div>
        <div class="rp-title">
          <h3>Tahmini IELTS bandı</h3>
          <span class="muted">${esc(when)} · ${r.words} kelimeyle · ${r.descriptor_source === 'official-2023' ? 'IELTS resmi band tanımlayıcılarına (Mayıs 2023) göre' : 'IELTS band tanımlayıcılarının özetine göre'} yapay zekâ değerlendirmesi; resmi puan değildir</span>
          ${changed ? '<span class="rp-stale">Yazı bu analizden sonra değişti</span>' : ''}
        </div>
        <button type="button" data-act="essay-report">↻ Yeniden analiz et</button>
      </div>
      <div class="rp-criteria">${CRITERIA(r.criterion_name || 'Task Response').map(([k, en, tr]) => {
        const c = r.criteria?.[k];
        return c ? `<div class="rp-crit">
          <div class="rp-crit-head"><span><b>${esc(en)}</b> <small class="muted">${esc(tr)}</small></span><b class="rp-score">${c.band.toFixed(1)}</b></div>
          ${bandBar(c.band)}
          <p>${esc(c.comment)}</p>
          ${c.descriptor ? `<p class="rp-desc"><b>Band tanımlayıcısına göre:</b> ${esc(c.descriptor)}</p>` : ''}
          ${c.evidence?.length ? `<div class="rp-evidence">${c.evidence.map((q) => `<button type="button" data-act="rp-goto" data-text="${esc(q)}" title="Metinde göster"><q>${esc(q)}</q></button>`).join('')}</div>` : ''}
          ${c.next_band && c.band < 9 ? `<p class="rp-next"><b>Band ${Math.min(9, Math.floor(c.band) + 1)} için:</b> ${esc(c.next_band)}</p>` : ''}
        </div>` : '';
      }).join('')}</div>
      ${r.summary ? `<p class="rp-summary">${esc(r.summary)}</p>` : ''}
      ${r.figure_status === 'used' && r.figure_notes ? `<details class="rp-block rp-figure"><summary>${ic('image')} Yapay zekânın görselden okudukları <small class="muted">(rakamlar buna göre kontrol edildi${r.figure_model ? ` · ${esc(r.figure_model.split('/').pop())}` : ''})</small></summary>
        <p>${esc(r.figure_notes)}</p></details>` : ''}
      ${r.figure_status === 'failed' ? `<p class="rp-stale rp-fig-fail">${ic('image')} Görsel bu analizde okunamadı; değerlendirme sadece soru metnine göre yapıldı. Tekrar analiz etmeyi deneyebilirsin.${r.figure_error ? `<br><small>Neden: ${esc(r.figure_error)}</small>` : ''}</p>` : ''}
      <div class="rp-cols">${list(`${ic('checkCircle')} Güçlü yanlar`, r.strengths, 'good')}${list(`${ic('wrench')} Geliştirilecekler`, r.improvements, 'warn')}</div>
      ${r.errors?.length ? `<div class="rp-block"><h4>${ic('edit')} Hatalar ve doğruları <small class="muted">(metinde göstermek için tıkla)</small></h4>
        <div class="rp-errors">${r.errors.map((x) => `
          <button type="button" class="rp-err" data-act="rp-goto" data-text="${esc(x.original)}">
            <span class="rp-etype">${esc(ERR_TYPES[x.type] || x.type)}</span>
            <span><del>${esc(x.original)}</del> → <ins>${esc(x.correction)}</ins></span>
            ${x.explanation ? `<small>${esc(x.explanation)}</small>` : ''}
          </button>`).join('')}</div></div>` : ''}
      ${r.vocab_suggestions?.length ? `<div class="rp-block"><h4>${ic('book')} Destendeki kelimelerle yazabileceklerin <small class="muted">(metinde göstermek için tıkla)</small></h4>
        <div class="rp-errors">${r.vocab_suggestions.map((x) => `
          <button type="button" class="rp-err rp-vocab" data-act="rp-goto" data-text="${esc(x.original)}">
            <span class="rp-etype">${esc(x.word)}</span>
            <span><del>${esc(x.original)}</del><br><ins>${esc(x.suggestion)}</ins></span>
            ${x.why ? `<small>${esc(x.why)}</small>` : ''}
          </button>`).join('')}</div></div>` : ''}
      ${list(`${ic('rocket')} Daha yüksek band için`, r.band9_tips)}
      ${r.improved_sentence ? `<div class="rp-block"><h4>${ic('sparkles')} Örnek: cümleni yükselt</h4>
        <div class="rp-example"><del>${esc(r.improved_sentence.original)}</del><ins>${esc(r.improved_sentence.improved)}</ins></div></div>` : ''}
    </section>`;
}

function reportGoto(text) {
  const body = $('#es-body');
  if (!body || !text) return;
  const i = body.value.indexOf(text);
  if (i < 0) { toast('Bu ifade metinde artık bulunamadı (düzeltilmiş olabilir).', 'info'); return; }
  grammarGoto(grammar.matches.push({ offset: i, length: text.length, text, message: '', replacements: [], type: 'grammar', rule: '__goto' }) - 1);
  grammar.matches.pop();
}

function leaveEssay() {
  clearTimeout(grammar.timer);
  state.flushEssay?.();
  state.flushEssay = null;
}

/* =========================================================== Android güncelleme bildirimi */

const RELEASES_API = 'https://api.github.com/repos/emrebktas/kelime/releases/latest';
const APK_URL = 'https://github.com/emrebktas/kelime/releases/latest/download/kelime.apk';
const UPDATE_CHECK_EVERY = 6 * 3600 * 1000;
let updateCheckedAt = 0;
let updateDismissed = false;

/** Android uygulamasında GitHub'daki son APK sürümünü kendi sürümüyle karşılaştırır. */
async function checkForUpdate() {
  if (!NativeApp || updateDismissed || !navigator.onLine) return;
  if (Date.now() - updateCheckedAt < UPDATE_CHECK_EVERY) return;
  updateCheckedAt = Date.now();
  try {
    const [info, release] = await Promise.all([
      NativeApp.getInfo(),
      fetch(RELEASES_API, { headers: { Accept: 'application/vnd.github+json' } }).then((r) => (r.ok ? r.json() : null)),
    ]);
    // Etiket: android-v1.0.<derleme no>; uygulamanın derleme numarası (versionCode) ile karşılaştırılır
    const latest = Number(/^android-v\d+\.\d+\.(\d+)$/.exec(release?.tag_name || '')?.[1]);
    const current = Number(info.build);
    if (!latest || !current || latest <= current) return;
    const notes = (release.body || '').split('\n').filter((l) => l.startsWith('- ')).slice(0, 4).map((l) => l.slice(2));
    showUpdateBanner(`1.0.${latest}`, info.version, notes);
  } catch (e) {
    console.warn('Güncelleme kontrolü yapılamadı', e);
  }
}

export function showUpdateBanner(newVersion, currentVersion, notes = []) {
  if ($('#update-banner')) return;
  const el = document.createElement('div');
  el.id = 'update-banner';
  el.className = 'update-banner';
  el.innerHTML = `
    <div class="ub-text">
      <b>Yeni sürüm hazır: ${esc(newVersion)}</b> <span class="muted">· şu an ${esc(currentVersion)}</span>
      ${notes.length ? `<ul>${notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
    </div>
    <div class="ub-actions">
      <button class="ghost" data-ub="later">Sonra</button>
      <button class="primary" data-ub="go">İndir</button>
    </div>`;
  el.addEventListener('click', (e) => {
    const act = e.target.closest('[data-ub]')?.dataset.ub;
    if (!act) return;
    updateDismissed = true;
    el.remove();
    // Uygulama dışındaki adresler Android'de telefonun tarayıcısında açılır; APK oradan iner
    if (act === 'go') location.href = APK_URL;
  });
  document.body.append(el);
}

/* =========================================================== mesajlar */

// Ortak destede olduğun kişilerle birebir sohbet. Anlık bağlantı yerine kısa aralıklarla sorulur:
// sohbet açıkken birkaç saniyede bir, değilse yarım dakikada bir sadece okunmamış sayısı.
const chat = {
  contacts: null,     // kişi listesi (sunucudan)
  peer: null,         // açık sohbetteki kişinin id'si
  peerName: '',       // listede olmayan biri (ör. panodan) açıldıysa adı
  msgs: [],           // açık sohbetin mesajları (eskiden yeniye)
  hasMore: false,
  poll: null,
  listHtml: '',
  msgsHtml: '',
  unread: new Map(),  // gönderen id -> { display_name, unread, last_at, last_body }
  unreadReady: false, // ilk okumada "yeni mesaj" bildirimi gösterme
  lastNotified: 0,
  open: false,        // sohbet penceresi açık mı
  userId: null,       // pencere kimin için dolduruldu (hesap değişince boşaltılır)
  missing: false,     // sunucuda mesaj fonksiyonları yok (SQL çalıştırılmadı)
};
const CHAT_PAGE = 50;

function renderChatBadges() {
  const on = sync.enabled && !!sync.user() && !chat.missing;
  const total = [...chat.unread.values()].reduce((a, u) => a + u.unread, 0);
  const label = total > 99 ? '99+' : String(total);
  const fab = $('#chat-fab');
  fab.classList.toggle('hidden', !on);
  fab.setAttribute('aria-label', total ? `Mesajlar, ${total} okunmamış` : 'Mesajlar');
  document.body.classList.toggle('has-chat', on); // sayfa altında ve bildirimlerde balona yer açılır
  if (chat.open && (!on || mockActive())) closeChat();
  $$('.chat-count').forEach((b) => { b.textContent = label; b.classList.toggle('hidden', !total); });
}

async function checkUnread() {
  if (!sync.user() || chat.missing || document.hidden || !navigator.onLine) return;
  let rows;
  try { rows = await sync.chatUnread(); } catch { return; }
  if (rows === null) { chat.missing = !!sync.user(); renderChatBadges(); return; }
  const open = chat.open ? chat.peer : null; // açık sohbettekiler zaten okunuyor
  rows = rows.filter((r) => r.sender !== open);
  chat.unread = new Map(rows.map((r) => [r.sender, r]));
  const newest = rows.reduce((a, r) => (!a || r.last_at > a.last_at ? r : a), null);
  const t = newest ? new Date(newest.last_at).getTime() : 0;
  if (chat.unreadReady && t > chat.lastNotified) messageSound();
  if (chat.unreadReady && t > chat.lastNotified && !chat.open) {
    const el = toast(`💬 ${newest.display_name || 'Yeni mesaj'}: ${newest.last_body}`, 'info', 6000);
    el.classList.add('tappable');
    el.addEventListener('click', () => { el.remove(); showChat(newest.sender); });
  }
  chat.lastNotified = Math.max(chat.lastNotified, t);
  chat.unreadReady = true;
  renderChatBadges();
  if (chat.open) loadContacts();
}

/** Sohbet penceresini açar; bulunduğun sayfa değişmez. Kapatıp açınca kaldığın sohbet ve yazdığın taslak durur. */
function showChat(peer = null, name = '') {
  if (!sync.user() || chat.missing || mockActive()) return;
  chat.userId = sync.user().id;
  chat.open = true;
  $('#chat-panel').classList.remove('hidden');
  $('#chat-fab').setAttribute('aria-expanded', 'true');
  document.body.classList.add('chat-open');
  if (!chat.contacts) $('#chat-list').innerHTML = '<div class="muted chat-note">Yükleniyor…</div>';
  if (peer || chat.peer) openThread(peer || chat.peer, name);
  else { closeThread(); $('#chat-panel .chat-x').focus({ preventScroll: true }); }
  const box = $('#chat-msgs');
  if (box) box.scrollTop = box.scrollHeight;
  loadContacts();
  clearInterval(chat.poll);
  let tick = 0;
  chat.poll = setInterval(() => {
    if (document.hidden || !navigator.onLine) return;
    if (chat.peer) fetchThread().catch(() => {});
    if (++tick % 4 === 0) loadContacts();
  }, 4000);
}

function closeChat() {
  const panel = $('#chat-panel');
  const focused = panel.contains(document.activeElement);
  clearInterval(chat.poll);
  chat.open = false;
  panel.classList.add('hidden');
  $('#chat-fab').setAttribute('aria-expanded', 'false');
  document.body.classList.remove('chat-open');
  if (focused) $('#chat-fab').focus({ preventScroll: true });
}

/** Çıkış yapılınca ya da hesap değişince önceki hesabın sohbeti ekranda kalmasın. */
function resetChat() {
  const id = sync.user()?.id || null;
  if (chat.userId === id) return;
  closeChat();
  closeThread();
  Object.assign(chat, { userId: id, contacts: null, peerName: '', listHtml: '' });
  $('#chat-list').innerHTML = '';
}

const contactOf = (id) => chat.contacts?.find((c) => c.user_id === id);
const initialOf = (name) => esc((name || '?').charAt(0).toLocaleUpperCase('tr'));

function shortTime(iso) {
  const d = new Date(iso);
  const today = store.dayKey(Date.now()) === store.dayKey(d.getTime());
  return today ? d.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString('tr-TR', { day: 'numeric', month: 'short' });
}

async function loadContacts() {
  let list;
  try { list = await sync.chatContacts(); } catch (e) {
    if (!chat.contacts && $('#chat-list')) $('#chat-list').innerHTML = `<div class="muted chat-note">Kişiler yüklenemedi: ${esc(e.message)}</div>`;
    return;
  }
  if (!chat.open) return;
  if (list === null) {
    chat.missing = true;
    renderChatBadges();
    toast('Mesajlaşma sunucuda henüz kurulmadı. Uygulama yöneticisinin mesajlar SQL dosyasını çalıştırması gerekiyor.', 'error', 6000);
    return;
  }
  chat.contacts = list;
  renderContacts();
  if (chat.peer) renderThreadHead();
}

function renderContacts() {
  const box = $('#chat-list');
  if (!box || !chat.contacts) return;
  const html = chat.contacts.length
    ? chat.contacts.map((c) => {
      const unread = c.user_id === chat.peer ? 0 : c.unread;
      return `<button class="chat-contact ${c.user_id === chat.peer ? 'active' : ''} ${unread ? 'unread' : ''}" data-act="chat-open" data-peer="${c.user_id}">
        <span class="avatar sm">${initialOf(c.display_name)}</span>
        <span class="cc-info">
          <span class="cc-name">${esc(c.display_name || 'Kullanıcı')}</span>
          <span class="cc-last">${c.last_body ? `${c.last_from_me ? 'Sen: ' : ''}${esc(c.last_body)}` : '<i>Henüz mesaj yok</i>'}</span>
        </span>
        <span class="cc-side">${c.last_at ? `<span class="cc-time">${shortTime(c.last_at)}</span>` : ''}${unread ? `<span class="count-badge">${unread}</span>` : ''}</span>
      </button>`;
    }).join('')
    : `<div class="muted chat-note">Henüz kimseyle ortak desten yok. Bir desteni paylaş (deste › ${ic('gear', 'Ayarlar')} › Paylaş); katılan kişilerle buradan yazışabilirsin.</div>`;
  if (html !== chat.listHtml) { box.innerHTML = html; chat.listHtml = html; }
}

function openThread(peer, name = '') {
  if (!peer) return;
  const same = chat.peer === peer;
  chat.peer = peer;
  if (name) chat.peerName = name;
  if (!same) Object.assign(chat, { msgs: [], hasMore: false, msgsHtml: '' });
  $('#chat-panel').classList.add('has-peer');
  renderContacts();
  if (!same || !$('#chat-msgs')) {
    $('#chat-thread').innerHTML = `
      <header class="chat-head" id="chat-head"></header>
      <div class="chat-msgs" id="chat-msgs"><div class="muted chat-note">Yükleniyor…</div></div>
      <form class="chat-compose" id="chat-compose" autocomplete="off">
        <textarea id="chat-input" rows="1" maxlength="2000" placeholder="Mesaj yaz…" aria-label="Mesaj"></textarea>
        <button type="submit" class="primary chat-send" title="Gönder (Enter)" aria-label="Gönder">${ICON.send}</button>
      </form>
      <div class="chat-readonly muted hidden" id="chat-readonly">Artık ortak bir desteniz yok; yeni mesaj gönderemezsin.</div>`;
    const input = $('#chat-input');
    const grow = () => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 140)}px`; };
    input.addEventListener('input', grow);
    input.addEventListener('keydown', (e) => {
      // Bilgisayarda Enter gönderir, Shift+Enter alt satır; telefonda Enter alt satırdır
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !isMobile()) { e.preventDefault(); sendChat(); }
    });
    $('#chat-compose').addEventListener('submit', (e) => { e.preventDefault(); sendChat(); });
  }
  if (!isMobile()) $('#chat-input').focus({ preventScroll: true });
  renderThreadHead();
  // Okunmamışlardan düş
  if (chat.unread.delete(peer)) renderChatBadges();
  fetchThread(true).catch((e) => {
    if ($('#chat-msgs') && !chat.msgs.length) $('#chat-msgs').innerHTML = `<div class="muted chat-note">Mesajlar yüklenemedi: ${esc(e.message)}</div>`;
  });
}

function closeThread() {
  chat.peer = null;
  Object.assign(chat, { msgs: [], hasMore: false, msgsHtml: '' });
  $('#chat-panel').classList.remove('has-peer');
  $('#chat-thread').innerHTML = '';
  renderContacts();
}

// Sohbeti sadece kendin için temizler; karşı taraf mesajları görmeye devam eder
async function clearThread() {
  const peer = chat.peer;
  if (!peer) return;
  const name = contactOf(peer)?.display_name || chat.peerName || 'bu kişi';
  const ok = await confirmBox(`${name} ile olan tüm mesajlar senin tarafında silinecek. Karşı taraf mesajları görmeye devam eder.`,
    { ok: 'Temizle', danger: true, title: 'Sohbeti temizle' });
  if (!ok || chat.peer !== peer) return;
  try {
    if (!(await sync.clearChat(peer))) {
      toast('Sohbet temizleme sunucuda henüz kurulmadı (sohbet_temizle SQL dosyası çalıştırılmalı).', 'error', 5000);
      return;
    }
  } catch (e) { toast(`Temizlenemedi: ${e.message}`, 'error'); return; }
  if (chat.peer !== peer) return;
  Object.assign(chat, { msgs: chat.msgs.filter((m) => m.pending), hasMore: false });
  renderMessages(true);
  const c = contactOf(peer);
  if (c) { Object.assign(c, { last_body: null, last_at: null, unread: 0 }); renderContacts(); }
  toast('Sohbet temizlendi.');
}

function renderThreadHead() {
  const head = $('#chat-head');
  if (!head) return;
  const c = contactOf(chat.peer);
  const name = c?.display_name || chat.peerName || 'Kullanıcı';
  head.innerHTML = `
    <button type="button" class="icon-btn chat-back" data-act="chat-back" aria-label="Kişilere dön">${ICON.back}</button>
    <span class="avatar sm">${initialOf(name)}</span>
    <b>${esc(name)}</b>
    <button type="button" class="icon-btn chat-clear" data-act="chat-clear" title="Sohbeti temizle" aria-label="Sohbeti temizle">${ICON.trash}</button>
    <button type="button" class="icon-btn chat-x" data-act="chat-close" title="Kapat (Esc)" aria-label="Mesajları kapat">${ICON.x}</button>`;
  // Kişi listesinde varsa ve artık ortak deste yoksa sadece okunur
  const readonly = !!c && !c.can_send;
  $('#chat-compose')?.classList.toggle('hidden', readonly);
  $('#chat-readonly')?.classList.toggle('hidden', !readonly);
}

function mergeMessages(rows) {
  const byId = new Map(chat.msgs.map((m) => [m.id, m]));
  for (const r of rows) byId.set(r.id, r);
  chat.msgs = [...byId.values()].sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0));
}

async function fetchThread(first = false) {
  const peer = chat.peer;
  const rows = await sync.chatMessages(peer, null, CHAT_PAGE);
  if (chat.peer !== peer || !chat.open || rows === null) return;
  const known = new Set(chat.msgs.map((m) => m.id));
  if (!first && rows.some((m) => m.sender === peer && !known.has(m.id))) messageSound();
  mergeMessages(rows);
  if (first) chat.hasMore = rows.length === CHAT_PAGE;
  renderMessages(first);
  if (rows.some((m) => m.sender === peer && !m.read_at) && !document.hidden) {
    await sync.markChatRead(peer).catch(() => {});
    const c = contactOf(peer);
    if (c?.unread) { c.unread = 0; renderContacts(); }
  }
}

async function loadOlderMessages() {
  const peer = chat.peer;
  const oldest = chat.msgs.find((m) => !m.pending);
  if (!peer || !oldest) return;
  const box = $('#chat-msgs');
  const fromBottom = box.scrollHeight - box.scrollTop;
  const rows = await sync.chatMessages(peer, oldest.created_at, CHAT_PAGE);
  if (chat.peer !== peer || !rows) return;
  chat.hasMore = rows.length === CHAT_PAGE;
  mergeMessages(rows);
  renderMessages(false);
  box.scrollTop = box.scrollHeight - fromBottom; // okuduğun yer kaymasın
}

function dayLabel(iso) {
  const k = store.dayKey(new Date(iso).getTime());
  if (k === store.dayKey(Date.now())) return 'Bugün';
  if (k === store.dayKey(Date.now() - 86400_000)) return 'Dün';
  return new Date(iso).toLocaleDateString('tr-TR', { weekday: 'long', day: 'numeric', month: 'long' });
}

function renderMessages(toBottom) {
  const box = $('#chat-msgs');
  if (!box) return;
  const me = sync.user()?.id;
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  const lastMine = [...chat.msgs].reverse().find((m) => m.sender === me);
  let day = '';
  let html = chat.hasMore ? '<button type="button" class="link-btn chat-more" data-act="chat-more">Daha eski mesajları göster</button>' : '';
  for (const m of chat.msgs) {
    const d = dayLabel(m.created_at);
    if (d !== day) { html += `<div class="chat-day"><span>${esc(d)}</span></div>`; day = d; }
    const mine = m.sender === me;
    const time = new Date(m.created_at).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
    const status = m === lastMine ? (m.pending ? ' · gönderiliyor…' : m.read_at ? ' · görüldü' : ' · gönderildi') : '';
    html += `<div class="msg ${mine ? 'mine' : ''} ${m.pending ? 'pending' : ''}">
      <div class="bubble">${esc(m.body)}</div><span class="msg-time">${time}${status}</span></div>`;
  }
  if (!chat.msgs.length) html += '<div class="muted chat-note chat-first">Henüz mesaj yok. İlk mesajı sen gönder.</div>';
  if (html === chat.msgsHtml) return;
  box.innerHTML = html;
  chat.msgsHtml = html;
  if (toBottom || nearBottom) box.scrollTop = box.scrollHeight;
}

async function sendChat() {
  const input = $('#chat-input');
  const text = input?.value.trim();
  const peer = chat.peer;
  if (!text || !peer) return;
  if (text.length > 2000) { toast('Mesaj en fazla 2000 karakter olabilir.', 'error'); return; }
  const temp = { id: `tmp-${Date.now()}`, sender: sync.user()?.id, body: text, created_at: new Date().toISOString(), pending: true };
  chat.msgs.push(temp);
  input.value = '';
  input.style.height = 'auto';
  renderMessages(true);
  try {
    const saved = await sync.sendMessage(peer, text);
    chat.msgs = chat.msgs.filter((m) => m !== temp);
    if (saved) mergeMessages([saved]);
  } catch (e) {
    chat.msgs = chat.msgs.filter((m) => m !== temp);
    if (chat.peer === peer && !input.value) input.value = text; // yazdığın kaybolmasın
    toast(e.message, 'error', 5000);
  }
  if (chat.peer !== peer) return;
  renderMessages(true);
  loadContacts();
}

/* =========================================================== Task 1 ifadeleri (kolokasyon rehberi) */

// İçerik web/content/task1-collocations.json dosyasından gelir (uygulamayla birlikte paketlenir, çevrimdışı da çalışır).
// Task 2 için aynı biçimde ikinci bir dosya eklenebilir.
const PHRASE_SETS = { task1: 'content/task1-collocations.json' };
const phrases = { data: null, loading: null, tab: null, query: '' };
const PHR_EXTRA_TABS = [['ref', 'Tablolar'], ['grammar', 'Gramer ve hatalar'], ['study', 'Çalışma listesi']];

function loadPhrases() {
  if (phrases.data) return Promise.resolve(phrases.data);
  phrases.loading ||= fetch(PHRASE_SETS.task1).then((r) => {
    if (!r.ok) throw new Error('İfade listesi yüklenemedi.');
    return r.json();
  }).then((d) => { phrases.data = d; return d; }).finally(() => { phrases.loading = null; });
  return phrases.loading;
}

const phrTabTitle = (c) => c.title.split(' – ')[0].replace('Bütün soru tiplerinde kullanılabilecek ifadeler', 'Genel');

/** İfade rehberi (Yazılarım › Task 1 ifadeleri). Tıklanan ifade kopyalanır. */
async function renderPhrases(box) {
  box.innerHTML = '<div class="muted">Yükleniyor…</div>';
  let d;
  try { d = await loadPhrases(); } catch (e) { box.innerHTML = `<div class="muted">${esc(e.message)}</div>`; return; }
  const cats = Object.entries(d.categories);
  phrases.tab ||= prefs.phrTab && (d.categories[prefs.phrTab] || PHR_EXTRA_TABS.some(([k]) => k === prefs.phrTab)) ? prefs.phrTab : cats[0][0];
  box.innerHTML = `
    <div class="phr-top">
      <input type="search" class="phr-search" placeholder="İfade ara (İngilizce ya da Türkçe)…" value="${esc(phrases.query)}" aria-label="İfade ara">
      <span class="muted phr-hint">İfadeye ya da örnek cümleye tıkla: kopyalanır</span>
    </div>
    <div class="phr-tabs" role="tablist">
      ${cats.map(([k, c]) => `<button type="button" role="tab" data-phr-tab="${k}">${esc(phrTabTitle(c))}</button>`).join('')}
      ${PHR_EXTRA_TABS.map(([k, t]) => `<button type="button" role="tab" class="extra" data-phr-tab="${k}">${t}</button>`).join('')}
    </div>
    <div class="phr-body"></div>`;
  const body = $('.phr-body', box);
  const draw = () => {
    $$('[data-phr-tab]', box).forEach((b) => b.classList.toggle('on', !phrases.query && b.dataset.phrTab === phrases.tab));
    body.innerHTML = phrases.query ? phrSearchHtml(d, phrases.query) : phrTabHtml(d, phrases.tab);
  };
  draw();
  $('.phr-search', box).addEventListener('input', (e) => { phrases.query = e.target.value.trim(); draw(); });
  box.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-phr-tab]')?.dataset.phrTab;
    if (tab) {
      phrases.tab = tab;
      phrases.query = '';
      $('.phr-search', box).value = '';
      prefs.phrTab = tab;
      savePrefs();
      draw();
      body.scrollIntoView({ block: 'nearest' });
      return;
    }
    const text = e.target.closest('[data-phr]')?.dataset.phr;
    if (text) {
      navigator.clipboard?.writeText(text).then(() => toast(`Kopyalandı: ${text}`, 'success', 1400), () => toast('Kopyalanamadı.', 'error'));
    }
  });
  box.addEventListener('change', (e) => {
    const id = e.target.dataset.phrCheck;
    if (!id) return;
    prefs.phrChecklist = { ...(prefs.phrChecklist || {}), [id]: e.target.checked };
    if (!e.target.checked) delete prefs.phrChecklist[id];
    savePrefs();
    const done = Object.keys(prefs.phrChecklist).length;
    const counter = $('.phr-check-count', box);
    if (counter) counter.textContent = `${done} / ${d.study_checklist.length}`;
  });
}

function phrEntryHtml(en, tr, example) {
  return `<div class="phr-entry">
    <button type="button" class="phr-en" data-phr="${esc(en)}" title="${esc(en)}">${esc(en)}</button>
    <span class="phr-tr">${esc(tr || '')}</span>
    ${example ? `<button type="button" class="phr-ex" data-phr="${esc(example)}">${esc(example)}</button>` : ''}
  </div>`;
}

function phrTabHtml(d, tab) {
  const c = d.categories[tab];
  if (c) {
    return `<div class="phr-groups">${c.groups.map((g) => `
      <section class="phr-group">
        <h4>${esc(g.title)} <small class="muted">${g.entries.length}</small></h4>
        ${g.entries.map((x) => phrEntryHtml(x.en, x.tr, x.example)).join('')}
      </section>`).join('')}</div>
      ${c.model_sentences?.length ? `<section class="phr-group phr-models">
        <h4>Örnek cümleler</h4>
        ${c.model_sentences.map((m) => `<button type="button" class="phr-model" data-phr="${esc(m)}">${esc(m)}</button>`).join('')}
      </section>` : ''}`;
  }
  if (tab === 'ref') {
    const r = d.reference_tables || {};
    return `<div class="phr-groups">
      <section class="phr-group"><h4>Pie chart: yüzde → kesir</h4>
        <table class="phr-table">${(r.pie_chart_fractions || []).map((x) => `<tr><td>${esc(x.percentage)}</td><td><button type="button" class="phr-en" data-phr="${esc(x.expression)}">${esc(x.expression)}</button></td></tr>`).join('')}</table>
      </section>
      <section class="phr-group"><h4>Process: fiiller (passive için 3. hâl)</h4>
        <table class="phr-table">${(r.process_verbs || []).map((x) => `<tr><td><b>${esc(x.base)}</b></td><td><button type="button" class="phr-en" data-phr="${esc(x.past_participle)}">${esc(x.past_participle)}</button></td><td class="muted">${esc(x.tr)}</td></tr>`).join('')}</table>
      </section>
    </div>`;
  }
  if (tab === 'grammar') {
    return `<div class="phr-groups">
      <section class="phr-group"><h4>Gramer notları</h4>
        ${(d.grammar_notes || []).map((n) => `<div class="phr-note">
          <b>${esc(n.topic)}</b>
          ${n.rule ? `<div class="phr-rule">${esc(n.rule)}</div>` : ''}
          ${n.note_tr ? `<div class="muted">${esc(n.note_tr)}</div>` : ''}
          ${(n.examples || []).map((x) => `<div class="phr-pair"><span>${esc(x.en)}</span><span class="muted">${esc(x.tr)}</span></div>`).join('')}
          ${n.incorrect ? `<div class="phr-wrong">${ic('x', 'Yanlış')} ${esc(n.incorrect)}</div>` : ''}
          ${(n.correct || []).map((x) => `<div class="phr-right">${ic('check', 'Doğru')} ${esc(x)}</div>`).join('')}
        </div>`).join('')}
      </section>
      <section class="phr-group"><h4>Sık yapılan hatalar</h4>
        ${(d.common_mistakes || []).map((m) => `<div class="phr-note"><div class="phr-wrong">${ic('x', 'Yanlış')} ${esc(m.incorrect)}</div><div class="phr-right">${ic('check', 'Doğru')} ${esc(m.correct)}</div></div>`).join('')}
      </section>
      <section class="phr-group phr-wide"><h4>Cümleni yükselt</h4>
        ${(d.sentence_upgrades || []).map((u) => `<div class="phr-upgrade">
          <span class="phr-ctx">${esc(phrTabTitle(d.categories[u.context] || { title: u.context }))}</span>
          <div><small class="muted">Temel</small> ${esc(u.basic)}</div>
          <div><small class="muted">İyi</small> ${esc(u.improved)}</div>
          <div class="phr-adv"><small class="muted">İleri</small> <button type="button" class="phr-model" data-phr="${esc(u.advanced)}">${esc(u.advanced)}</button></div>
        </div>`).join('')}
      </section>
    </div>`;
  }
  // Çalışma listesi: işaretler cihazda hatırlanır
  const checked = prefs.phrChecklist || {};
  const done = (d.study_checklist || []).filter((x) => checked[x.id]).length;
  return `<div class="phr-groups">
    <section class="phr-group"><h4>Çalışma listesi <span class="phr-check-count muted">${done} / ${(d.study_checklist || []).length}</span></h4>
      ${(d.study_checklist || []).map((x) => `<label class="phr-check"><input type="checkbox" data-phr-check="${x.id}" ${checked[x.id] ? 'checked' : ''}><span>${esc(x.phrase)}</span></label>`).join('')}
    </section>
    <section class="phr-group"><h4>Neye odaklanmalı?</h4>
      ${Object.entries(d.study_strategy || {}).map(([k, v]) => `<div class="phr-note"><b>${esc(k.replace(/_/g, ' / '))}</b><div class="muted">${esc(v)}</div></div>`).join('')}
      ${(d.additional_notes_tr || []).map((n) => `<div class="phr-note">${ic('bulb')} ${esc(n)}</div>`).join('')}
    </section>
  </div>`;
}

function phrSearchHtml(d, q) {
  const needle = q.toLocaleLowerCase('tr');
  const hit = (...xs) => xs.some((x) => x && String(x).toLocaleLowerCase('tr').includes(needle));
  const sections = Object.values(d.categories).map((c) => {
    const rows = c.groups.flatMap((g) => g.entries.filter((x) => hit(x.en, x.tr, x.example)).map((x) => ({ ...x, group: g.title })));
    return rows.length ? `<section class="phr-group"><h4>${esc(phrTabTitle(c))} <small class="muted">${rows.length}</small></h4>
      ${rows.map((x) => phrEntryHtml(x.en, x.tr, x.example)).join('')}</section>` : '';
  }).join('');
  return sections ? `<div class="phr-groups">${sections}</div>` : `<p class="muted">“${esc(q)}” için ifade bulunamadı.</p>`;
}

/** Yazılarım bölümünün sekmeleri: yazılar, essay şemaları, Task 1 ifadeleri ve değerlendirme. */
function essaysTabs(active) {
  return `<div class="seg essays-tabs" role="tablist">
    <button type="button" role="tab" data-act="essays" class="${active === 'essays' ? 'on' : ''}" aria-selected="${active === 'essays'}">${ic('pen')} Yazılarım</button>
    <button type="button" role="tab" data-act="structures" class="${active === 'structures' ? 'on' : ''}" aria-selected="${active === 'structures'}">${ic('layers')} Essay şemaları</button>
    <button type="button" role="tab" data-act="phrases" class="${active === 'phrases' ? 'on' : ''}" aria-selected="${active === 'phrases'}">${ic('book')} Task 1 ifadeleri</button>
    <button type="button" role="tab" data-act="criteria" class="${active === 'criteria' ? 'on' : ''}" aria-selected="${active === 'criteria'}">${ic('clipboard')} Değerlendirme</button>
  </div>`;
}

/* ---- IELTS Writing değerlendirme kriterleri (resmi band tanımlayıcılarının Türkçe özeti) */

let criteriaData = null;
async function showCriteria() {
  leaveStudy();
  state.view = 'criteria';
  document.body.classList.remove('menu-open');
  renderSidebar();
  setTitle('Değerlendirme kriterleri');
  main.innerHTML = `
    <div class="page criteria-page">
      <header class="deck-head">
        <button class="icon-btn head-btn" data-act="home" title="Ana sayfaya dön (Esc)" aria-label="Ana sayfaya dön">${ICON.home}</button>
        <div class="deck-title">
          <h1>Yazılarım</h1>
          <div class="sub">IELTS Writing değerlendirme kriterleri · Band 4–9</div>
        </div>
        <button class="primary" data-act="essay-new">+ Yeni yazı</button>
      </header>
      ${essaysTabs('criteria')}
      <div id="cr-root"><div class="muted">Yükleniyor…</div></div>
    </div>`;
  try {
    criteriaData ||= await fetch('content/writing-criteria.json').then((r) => { if (!r.ok) throw new Error(); return r.json(); });
  } catch {
    $('#cr-root').innerHTML = '<p class="muted">Kriterler yüklenemedi.</p>';
    return;
  }
  renderCriteria();
}

function renderCriteria() {
  const box = $('#cr-root');
  const d = criteriaData;
  if (!box || !d) return;
  const task = prefs.criteriaTask === 'task1' ? 'task1' : 'task2';
  const pick = (v) => (v && typeof v === 'object' ? v[task] : v);
  const bands = ['9', '8', '7', '6', '5', '4'];
  box.innerHTML = `
    <div class="cr-top">
      <div class="seg cr-task" role="tablist">
        <button type="button" data-cr-task="task1" class="${task === 'task1' ? 'on' : ''}">Task 1 · Academic</button>
        <button type="button" data-cr-task="task2" class="${task === 'task2' ? 'on' : ''}">Task 2 · Essay</button>
      </div>
      <span class="muted cr-note">${esc(d.note)} <a href="${esc(d.source_url)}" target="_blank" rel="noopener">ielts.org</a></span>
    </div>
    <section class="panel cr-scoring">
      <h3>Puan nasıl verilir?</h3>
      <ul>${d.scoring.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
    </section>
    ${d.criteria.map((c) => `
      <details class="panel cr-crit" ${prefs.criteriaOpen?.[c.key] === false ? '' : 'open'} data-cr="${c.key}">
        <summary><b>${esc(pick(c.name))}</b> <span class="muted">${esc(pick(c.tr))} · %25</span></summary>
        <p class="cr-about">${esc(pick(c.about))}</p>
        <div class="cr-bands">${bands.map((b) => `
          <div class="cr-band"><span class="cr-b b${b}">${b}</span><p>${esc(pick(c.bands[b]))}</p></div>`).join('')}
        </div>
        <div class="cr-tips"><b>Puanını yükseltmek için</b><ul>${(pick(c.tips) || []).map((t) => `<li>${esc(t)}</li>`).join('')}</ul></div>
      </details>`).join('')}`;
  box.querySelectorAll('[data-cr-task]').forEach((b) => b.addEventListener('click', () => {
    prefs.criteriaTask = b.dataset.crTask;
    savePrefs();
    renderCriteria();
  }));
  box.querySelectorAll('details[data-cr]').forEach((el) => el.addEventListener('toggle', () => {
    prefs.criteriaOpen = { ...(prefs.criteriaOpen || {}), [el.dataset.cr]: el.open };
    savePrefs();
  }));
}

/* ---- Task 2 essay şemaları: her essay tipi için paragraf paragraf hap bilgi */

let structuresData = null;
async function showStructures() {
  leaveStudy();
  state.view = 'structures';
  document.body.classList.remove('menu-open');
  renderSidebar();
  setTitle('Essay şemaları');
  main.innerHTML = `
    <div class="page structures-page">
      <header class="deck-head">
        <button class="icon-btn head-btn" data-act="home" title="Ana sayfaya dön (Esc)" aria-label="Ana sayfaya dön">${ICON.home}</button>
        <div class="deck-title">
          <h1>Yazılarım</h1>
          <div class="sub">IELTS Writing Task 2 · essay tiplerine göre yazım şemaları</div>
        </div>
        <button class="primary" data-act="essay-new">+ Yeni yazı</button>
      </header>
      ${essaysTabs('structures')}
      <div id="esx-root"><div class="muted">Yükleniyor…</div></div>
    </div>`;
  try {
    structuresData ||= await fetch('content/essay-structures.json').then((r) => { if (!r.ok) throw new Error(); return r.json(); });
  } catch {
    const box = $('#esx-root');
    if (box) box.innerHTML = '<p class="muted">Şemalar yüklenemedi.</p>';
    return;
  }
  renderStructures();
}

function renderStructures() {
  const box = $('#esx-root');
  const d = structuresData;
  if (!box || !d) return;
  const t = d.types.find((x) => x.key === prefs.esxType) || d.types[0];
  const showEx = !!prefs.esxExample;
  const idea = (n) => (n ? `i${n}` : '');
  const list = (tag, xs) => `<${tag}>${xs.map((x) => `<li>${esc(x)}</li>`).join('')}</${tag}>`;
  box.innerHTML = `
    <div class="phr-tabs" role="group" aria-label="Essay tipi">${d.types.map((x) => `
      <button type="button" data-esx-type="${x.key}" class="${x === t ? 'on' : ''}" aria-pressed="${x === t}">${esc(x.name)}</button>`).join('')}
    </div>
    <section class="panel esx-pill">
      <h3>${esc(t.name)} <span class="muted">${esc(t.tr)}</span></h3>
      <p class="esx-key">${ic('bulb')} ${esc(t.pill)}</p>
      <div class="esx-cues"><span class="muted">Soruda bunu görürsen:</span> ${t.cues.map((c) => `<q>${esc(c)}</q>`).join(' ')}</div>
    </section>
    <div class="esx-bar">
      <span class="esx-tag i1">${esc(t.ideas[0])}</span><span class="esx-tag i2">${esc(t.ideas[1])}</span>
      <button type="button" data-esx-ex aria-pressed="${showEx}">${showEx ? 'Örneği gizle' : 'Örnekle göster'}</button>
    </div>
    ${showEx ? `<p class="esx-q"><b>Örnek soru</b> ${esc(t.question)}</p>` : ''}
    <ol class="esx-flow">${t.blocks.map((b) => `
      <li class="esx-block ${idea(b.idea)}">
        <div class="esx-para"><b>${esc(b.name)}</b><span>${esc(b.tr)}</span></div>
        <ol class="esx-rows">${b.rows.map((r) => `
          <li class="esx-row ${idea(r.idea)}"><b>${esc(r.en)}</b><span>${esc(r.tr)}</span>${showEx ? `<em>${esc(r.ex)}</em>` : ''}</li>`).join('')}
        </ol>
      </li>`).join('')}
    </ol>
    <p class="muted esx-note">${esc(d.note)}</p>
    <details class="panel cr-crit"><summary><b>Yazma sırası</b></summary>${list('ol', [...t.plan, ...d.common.write])}</details>
    <details class="panel cr-crit"><summary><b>Bitirince kontrol et</b></summary>${list('ul', [...t.check, ...d.common.check])}</details>`;
  box.querySelectorAll('[data-esx-type]').forEach((b) => b.addEventListener('click', () => {
    prefs.esxType = b.dataset.esxType;
    savePrefs();
    renderStructures();
    $(`[data-esx-type="${prefs.esxType}"]`)?.focus({ preventScroll: true });
  }));
  $('[data-esx-ex]', box).addEventListener('click', () => {
    prefs.esxExample = !showEx;
    savePrefs();
    renderStructures();
    $('[data-esx-ex]')?.focus({ preventScroll: true });
  });
}

function showPhrases() {
  leaveStudy();
  state.view = 'phrases';
  document.body.classList.remove('menu-open');
  renderSidebar();
  setTitle('Task 1 ifadeleri');
  main.innerHTML = `
    <div class="page phrases-page">
      <header class="deck-head">
        <button class="icon-btn head-btn" data-act="home" title="Ana sayfaya dön (Esc)" aria-label="Ana sayfaya dön">${ICON.home}</button>
        <div class="deck-title">
          <h1>Yazılarım</h1>
          <div class="sub">IELTS Academic Writing Task 1 · soru tiplerine göre kolokasyonlar · hedef Band 7–9</div>
        </div>
        <button class="primary" data-act="essay-new">+ Yeni yazı</button>
      </header>
      ${essaysTabs('phrases')}
      <div id="phr-root"></div>
    </div>`;
  renderPhrases($('#phr-root'));
}

/* =========================================================== okuma (IELTS Reading) */

// Test biçimi (JSON): { format: 'kelime-reading', title, minutes?, parts: [{ title, passage_title, passage_subtitle?,
//   passage: [{ label?, text }] | "paragraflar\n\nile", groups: [{ type, instructions, title?, options?, template?, table?,
//   questions: [{ n, text?, options?, answer }] }] }] }
// Soru tipleri: tfng, ynng, mcq, mcq_multi (n: [13, 14], answer: ['B', 'C']), matching (grubun options listesinden harf/numara),
// gap (template içinde {{n}} ya da soru metninde ___; options varsa kelime kutusundan seçilir), short.
// Metin cevaplarında "/" ile alternatif ("colour/color"), parantez isteğe bağlı kısım ("(the) ocean").
const READING_TYPES = ['tfng', 'ynng', 'mcq', 'mcq_multi', 'matching', 'gap', 'short'];
const TFNG = { tfng: ['TRUE', 'FALSE', 'NOT GIVEN'], ynng: ['YES', 'NO', 'NOT GIVEN'] };
// Academic Reading: doğru sayısı → band (yaklaşık, resmi dönüşüm tablolarına göre)
const READING_BANDS = [[39, 9], [37, 8.5], [35, 8], [33, 7.5], [30, 7], [27, 6.5], [23, 6], [19, 5.5], [15, 5], [13, 4.5], [10, 4], [8, 3.5], [6, 3], [4, 2.5]];
// Listening (40 soru): doğru sayısı → band
const LISTENING_BANDS = [[39, 9], [37, 8.5], [35, 8], [32, 7.5], [30, 7], [26, 6.5], [23, 6], [18, 5.5], [16, 5], [13, 4.5], [11, 4], [8, 3.5], [6, 3], [4, 2.5]];
const reading = { id: null, part: 0, saveTimer: null, checked: false, pane: 'text', answers: {} };

const qKey = (q) => (Array.isArray(q.n) ? q.n.join('-') : String(q.n));
const qLabel = (q) => (Array.isArray(q.n) ? `${q.n[0]}–${q.n[q.n.length - 1]}` : String(q.n));
const qCount = (q) => (Array.isArray(q.n) ? q.n.length : 1);

/** İçe aktarılan testi doğrular ve düzenler. Hata varsa anlaşılır mesajla durur. */
function normalizeReading(raw, { lenient = false } = {}) {
  const d = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (d?.kind === 'writing') return normalizeWriting(d); // deneme sınavının Writing soruları
  if (!d || !Array.isArray(d.parts) || !d.parts.length) throw new Error('Bu bir okuma testi dosyası değil (“parts” listesi yok).');
  const seen = new Set();
  const parts = d.parts.map((p, pi) => {
    const passage = Array.isArray(p.passage)
      ? p.passage.map((x) => (typeof x === 'string' ? { text: x } : { label: x.label ? String(x.label) : '', text: String(x.text || '') }))
      : String(p.passage || '').split(/\n\s*\n/).filter((t) => t.trim()).map((t) => ({ text: t.trim() }));
    if (!passage.length && d.kind !== 'listening') throw new Error(`${pi + 1}. partın metni boş.`);
    const groups = (p.groups || []).map((g, gi) => {
      if (!READING_TYPES.includes(g.type)) throw new Error(`${pi + 1}. partta bilinmeyen soru tipi: ${g.type}`);
      const questions = (g.questions || []).map((q) => {
        const nums = Array.isArray(q.n) ? q.n.map(Number) : [Number(q.n)];
        if (nums.some((n) => !Number.isFinite(n))) { if (lenient) return null; throw new Error(`${pi + 1}. part, ${gi + 1}. grupta numarasız soru var.`); }
        if (nums.some((n) => seen.has(n))) { if (lenient) return null; throw new Error(`${nums.find((n) => seen.has(n))}. soru iki kez geçiyor.`); }
        nums.forEach((n) => seen.add(n));
        if (q.answer === undefined || q.answer === null || q.answer === '') {
          if (!lenient) throw new Error(`${nums[0]}. sorunun cevabı yok.`);
          q = { ...q, answer: Array.isArray(q.n) ? [] : '?' };
        }
        return { ...q, n: Array.isArray(q.n) ? nums : nums[0] };
      }).filter(Boolean);
      return { ...g, questions };
    });
    return { title: p.title || `Part ${pi + 1}`, passage_title: p.passage_title || '', passage_subtitle: p.passage_subtitle || '', passage, groups,
      ...(p.audio ? { audio: String(p.audio).slice(0, 500) } : {}) }; // Listening: Cambridge klasörüne göre ses yolu
  });
  return { format: 'kelime-reading', version: 1, kind: d.kind === 'listening' ? 'listening' : 'reading',
    title: String(d.title || 'Reading testi').slice(0, 200), source: d.source || '', minutes: Number(d.minutes) || 60, parts };
}

const allQuestions = (content) => content.parts.flatMap((p, pi) => p.groups.flatMap((g) => g.questions.map((q) => ({ ...q, group: g, part: pi }))));
const totalQuestions = (content) => allQuestions(content).reduce((a, q) => a + qCount(q), 0);

// Metin cevabı karşılaştırma: büyük/küçük harf, fazla boşluk ve noktalama önemsiz; "/" alternatif, "(...)" isteğe bağlı
const normText = (s) => String(s || '').toLocaleLowerCase('en').replace(/[‘’]/g, "'").replace(/[^\p{L}\p{N}'%\- ]+/gu, ' ').replace(/\s+/g, ' ').trim();
function answerVariants(ans) {
  return String(ans).split('/').flatMap((alt) => {
    const withOpt = alt.replace(/[()]/g, '');
    const without = alt.replace(/\([^)]*\)/g, '');
    return [withOpt, without];
  }).map(normText).filter(Boolean);
}
function isCorrect(q, given) {
  if (Array.isArray(q.n)) {
    const want = new Set(q.answer.map((x) => String(x).toUpperCase()));
    return (given || []).filter((x) => want.has(String(x).toUpperCase())).length; // doğru seçilen harf sayısı
  }
  if (given === undefined || given === null || given === '') return 0;
  const type = q.group.type;
  if (type === 'tfng' || type === 'ynng' || type === 'mcq' || type === 'matching' || (type === 'gap' && q.group.options)) {
    return String(given).trim().toUpperCase() === String(q.answer).trim().toUpperCase() ? 1 : 0;
  }
  return answerVariants(q.answer).includes(normText(given)) ? 1 : 0;
}
const hasKey = (q) => (Array.isArray(q.answer) ? q.answer.length > 0 : q.answer !== '?' && q.answer !== '' && q.answer != null);

function readingResult(content, answers) {
  const qs = allQuestions(content).filter(hasKey);
  let score = 0;
  const marks = {};
  for (const q of qs) {
    const got = isCorrect(q, answers[qKey(q)]);
    score += got;
    marks[qKey(q)] = got;
  }
  const total = qs.reduce((a, q) => a + qCount(q), 0);
  const scaled = Math.round((score / Math.max(total, 1)) * 40); // 40 soruluk teste göre
  const bands = content.kind === 'listening' ? LISTENING_BANDS : READING_BANDS;
  const band = total >= 30 ? (bands.find(([min]) => scaled >= min)?.[1] ?? 2) : null;
  return { score, total, band, marks, at: Math.floor(Date.now() / 1000) };
}
const correctText = (q) => (Array.isArray(q.answer) ? q.answer.join(', ') : String(q.answer).split('/')[0]);

/* ---- liste sayfası */

/** Okuma ve Listening listelerindeki test kartı. */
function readingItemHtml(t) {
  let total = 0;
  try { total = totalQuestions(t.content); } catch { /* bozuk içerik */ }
  // _mode gibi alt çizgiyle başlayan alanlar cevap değil (Listening modu vb.)
  const done = Object.entries(t.answers || {}).filter(([k, v]) => !k.startsWith('_') && (Array.isArray(v) ? v.length : String(v).trim())).length;
  return `<button class="essay-item" data-reading="${t.id}">
    <span class="ei-title">${esc(t.title)}</span>
    <span class="ei-meta"><span class="badge">${t.content.kind === 'listening' ? `${ic('headphones')} Listening · ` : ''}${(t.content.parts || []).length} part · ${total} soru</span>
      ${t.result ? `<span class="ei-ok">${t.result.score}/${t.result.total} doğru${t.result.band ? ` · Band ${t.result.band.toFixed(1)}` : ''}</span>`
        : done ? `<span class="muted">${done} soru cevaplandı</span>` : '<span class="muted">başlanmadı</span>'}
      <span class="muted">${new Date(t.edited_at * 1000).toLocaleDateString('tr-TR', { day: 'numeric', month: 'short', year: 'numeric' })}</span></span>
  </button>`;
}

/** Açık test listening ise Listening listesine, değilse Okuma listesine döner. */
function showTestList() {
  if (isListening(store.getReading(state.readingId))) showListenings(); else showReadings();
}

function showReadings() {
  leaveStudy();
  state.view = 'readings';
  document.body.classList.remove('menu-open');
  renderSidebar();
  setTitle('Okuma');
  const tests = store.listReadings().filter((t) => !isListening(t) && t.content?.kind !== 'writing');
  main.innerHTML = `
    <div class="page">
      <header class="deck-head">
        <button class="icon-btn head-btn" data-act="home" title="Ana sayfaya dön (Esc)" aria-label="Ana sayfaya dön">${ICON.home}</button>
        <div class="deck-title">
          <h1>Okuma</h1>
          <div class="sub">IELTS Reading · ${tests.length} test</div>
        </div>
        <button class="primary" data-act="reading-import">+ Test ekle</button>
      </header>
      <div id="rd-jobs"></div>
      ${tests.length ? `<div class="essay-list">${tests.map(readingItemHtml).join('')}</div>` : `<div class="panel empty">Henüz okuma testi yok. “+ Test ekle” ile bir test ekleyebilir ya da örnek testle deneyebilirsin.</div>`}
    </div>`;
  renderReadingJobs();
}

/* ---- PDF'den test oluşturma: sayfalar kullanıcının hesabındaki yapay zekâyla okunur, test arkada oluşur */

let pdfjs = null;
async function loadPdfJs() {
  if (!pdfjs) {
    pdfjs = await import('../vendor/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href;
  }
  return pdfjs;
}

/** "15-27, 30" → [15, 16, …, 27, 30] */
function parsePages(text, max) {
  const out = [];
  for (const part of String(text || '').split(/[,;\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d+)(?:-(\d+))?$/);
    if (!m) throw new Error(`Sayfa aralığı anlaşılamadı: “${part}”. Örnek: 15-27`);
    const a = Number(m[1]);
    const b = Number(m[2] || m[1]);
    if (a < 1 || b > max || a > b) throw new Error(`Sayfalar 1–${max} arasında olmalı.`);
    for (let i = a; i <= b; i++) out.push(i);
  }
  return [...new Set(out)];
}

async function pdfPageCanvas(pdf, n, width) {
  const page = await pdf.getPage(n);
  const vp1 = page.getViewport({ scale: 1 });
  const vp = page.getViewport({ scale: width / vp1.width });
  const c = document.createElement('canvas');
  c.width = Math.round(vp.width);
  c.height = Math.round(vp.height);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  page.cleanup();
  return c;
}

/** Yapay zekâya gidecek sayfa görüntüsü (sunucu sınırı ~400 bin karakter). */
async function pdfPageImage(pdf, n) {
  for (const [w, q] of [[1400, 0.72], [1200, 0.65], [1000, 0.6]]) {
    const data = (await pdfPageCanvas(pdf, n, w)).toDataURL('image/jpeg', q);
    if (data.length < 380_000) return data;
  }
  throw new Error(`${n}. sayfa çok büyük.`);
}

function pdfImportModal() {
  if (!sync.user()) { toast('PDF\'den test oluşturmak için giriş yapmalısın (sayfalar hesabındaki yapay zekâyla okunur).', 'info'); return authModal(); }
  let pdf = null;
  let fileName = '';
  const form = openModal(`
    <h2>${ic('doc')} PDF'den test oluştur</h2>
    <p class="muted" style="font-size:13px">Kendi PDF'indeki bir okuma testini seç. Seçtiğin sayfalar hesabındaki yapay zekâyla okunur ve test
      sadece senin hesabına eklenir. Birkaç dakika sürer; işlem arkada çalışır, uygulamayı kullanmaya devam edebilirsin (uygulama açık kalmalı).</p>
    <label>PDF dosyası<input type="file" name="pdf" accept="application/pdf,.pdf"></label>
    <div id="pi-info" class="muted" style="font-size:13px"></div>
    <div id="pi-fields" class="hidden">
      <label>Test adı<input name="title" maxlength="200" placeholder="ör. Cambridge 13 · Test 1"></label>
      <div class="pi-row">
        <label>Okuma sayfaları <small>3 pasaj ve soruları</small><input name="pages" placeholder="ör. 15-27"></label>
        <label>Cevap anahtarı sayfası <small>isteğe bağlı</small><input name="key" placeholder="ör. 117"></label>
      </div>
      <div class="pi-thumbs" id="pi-thumbs"></div>
    </div>
    <div class="modal-actions">
      <button type="button" data-close>Vazgeç</button>
      <button type="submit" class="primary" id="pi-go" disabled>Oluştur</button>
    </div>`, {
    wide: true,
    onSubmit: (f) => {
      if (!pdf) return false;
      let pages;
      let keyPages;
      try {
        pages = parsePages(f.pages.value, pdf.numPages);
        keyPages = parsePages(f.key.value, pdf.numPages);
      } catch (e) { toast(e.message, 'error'); return false; }
      if (!pages.length) { toast('Okuma sayfalarını yaz (ör. 15-27).', 'info'); return false; }
      if (pages.length > 20) { toast('Bir testte en fazla 20 sayfa seçilebilir.', 'error'); return false; }
      runReadingJob({ pdf, title: f.title.value.trim() || fileName, pages, keyPages });
      if (state.view !== 'readings') showReadings();
    },
  });
  let thumbTimer = null;
  const drawThumbs = () => {
    clearTimeout(thumbTimer);
    thumbTimer = setTimeout(async () => {
      const box = $('#pi-thumbs', form);
      if (!box || !pdf) return;
      let list = [];
      try { list = [...parsePages(form.pages.value, pdf.numPages).map((n) => [n, '']), ...parsePages(form.key.value, pdf.numPages).map((n) => [n, 'key'])]; } catch { box.innerHTML = ''; return; }
      box.innerHTML = list.slice(0, 24).map(([n, k]) => `<figure class="${k}"><canvas data-pn="${n}"></canvas><figcaption>${k ? `${ic('key', 'Cevap anahtarı')} ` : ''}s. ${n}</figcaption></figure>`).join('');
      for (const cv of $$('canvas[data-pn]', box)) {
        const src = await pdfPageCanvas(pdf, Number(cv.dataset.pn), 110).catch(() => null);
        if (!src || !cv.isConnected) continue;
        cv.width = src.width; cv.height = src.height;
        cv.getContext('2d').drawImage(src, 0, 0);
      }
    }, 400);
  };
  form.pages.addEventListener('input', drawThumbs);
  form.key.addEventListener('input', drawThumbs);
  form.pdf.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const info = $('#pi-info', form);
    info.textContent = 'PDF açılıyor…';
    try {
      const lib = await loadPdfJs();
      pdf = await lib.getDocument({ data: await file.arrayBuffer(), isEvalSupported: false }).promise;
    } catch (err) {
      console.warn(err);
      info.textContent = 'PDF açılamadı. Dosya bozuk ya da şifreli olabilir.';
      return;
    }
    fileName = file.name.replace(/\.pdf$/i, '');
    info.textContent = `${file.name} · ${pdf.numPages} sayfa. Okuma testinin sayfalarını yaz; aşağıda önizlemeleri görünür.`;
    $('#pi-fields', form).classList.remove('hidden');
    form.title.value ||= fileName;
    $('#pi-go', form).disabled = false;
    form.pages.focus();
  });
}

const readingJobs = [];

function renderReadingJobs() {
  const box = $('#rd-jobs');
  if (!box) return;
  box.innerHTML = readingJobs.map((j, i) => `<div class="panel rd-job ${j.error ? 'error' : ''}">
    <div><b>${ic('doc')} ${esc(j.title)}</b> <span class="muted">${esc(j.status)}</span></div>
    ${j.error ? `<div class="rd-job-err">${esc(j.error)}</div>` : `<div class="rd-job-bar"><span style="width:${Math.round((j.done / Math.max(1, j.total)) * 100)}%"></span></div>`}
    ${j.error || j.finished ? `<button type="button" class="ghost" data-job-close="${i}">Kapat</button>` : ''}
  </div>`).join('');
  $$('[data-job-close]', box).forEach((b) => b.addEventListener('click', () => { readingJobs.splice(Number(b.dataset.jobClose), 1); renderReadingJobs(); }));
}

/** Pasajları ayırır ("READING PASSAGE 1/2/3" başlıklarından); bulamazsa tek pasaj sayar. */
function splitPassages(text) {
  const idx = [...text.matchAll(/READING\s+PASSAGE\s*\d/gi)].map((m) => m.index);
  if (idx.length < 2) return [text];
  return idx.map((start, i) => text.slice(i === 0 ? 0 : start, idx[i + 1] ?? text.length));
}

async function runReadingJob({ pdf, title, pages, keyPages }) {
  const job = { title, status: 'başlıyor…', done: 0, total: pages.length + keyPages.length + 3, error: '', finished: false };
  readingJobs.push(job);
  const update = (status) => { job.status = status; renderReadingJobs(); };
  try {
    // 1) Sayfaları oku (aynı anda 2 sayfa; hata olursa bir kez daha dene)
    const all = [...pages, ...keyPages];
    const texts = new Map();
    let next = 0;
    const worker = async () => {
      while (next < all.length) {
        const n = all[next++];
        let text = '';
        for (let attempt = 0; attempt < 2 && !text; attempt++) {
          try { text = (await sync.aiOcrPage(await pdfPageImage(pdf, n))).text; } catch (e) { if (attempt) throw new Error(`${n}. sayfa okunamadı: ${e.message}`); }
        }
        texts.set(n, text);
        job.done++;
        update(`sayfalar okunuyor ${texts.size}/${all.length}…`);
      }
    };
    update(`sayfalar okunuyor 0/${all.length}…`);
    await Promise.all([worker(), worker()]);
    // 2) Pasajlara böl ve her birini test biçimine çevir
    const body = pages.map((n) => texts.get(n)).join('\n\n');
    let key = keyPages.map((n) => texts.get(n)).join('\n\n');
    const readingAt = key.search(/READING/i);
    if (readingAt > 0) key = key.slice(readingAt); // anahtar sayfasında dinleme cevapları da olabilir
    const chunks = splitPassages(body);
    job.total = job.done + chunks.length;
    const parts = [];
    for (const [i, chunk] of chunks.entries()) {
      update(`Part ${i + 1}/${chunks.length} hazırlanıyor…`);
      let part = null;
      for (let attempt = 0; attempt < 2 && !part; attempt++) {
        try { part = await sync.aiReadingPart(chunk, key, `Part ${i + 1}`); } catch (e) { if (attempt) throw new Error(`Part ${i + 1} oluşturulamadı: ${e.message}`); }
      }
      parts.push({ ...part, title: `Part ${i + 1}` });
      job.done++;
      renderReadingJobs();
    }
    const content = normalizeReading({ format: 'kelime-reading', title, minutes: 60, parts }, { lenient: true });
    const rec = store.createReading(content);
    const missing = allQuestions(content).filter((q) => q.answer === '?' || (Array.isArray(q.answer) && !q.answer.length)).length;
    job.finished = true;
    update(`hazır: ${content.parts.length} part, ${totalQuestions(content)} soru${missing ? ` · ${missing} sorunun cevabı bulunamadı` : ''}`);
    toast(`“${rec.title}” hazır.`, 'success');
    if (state.view === 'readings') showReadings();
  } catch (e) {
    console.warn('PDF testi oluşturulamadı', e);
    job.error = e.message;
    update('oluşturulamadı');
  }
}

function readingImportModal() {
  const form = openModal(`
    <h2>Okuma testi ekle</h2>
    <p class="muted" style="font-size:13px">Testler sadece senin hesabında saklanır ve cihazların arasında eşitlenir.
      PDF'teki bir testi uygulamanın okuma biçimine (JSON) çevirip buradan ekleyebilirsin.</p>
    <div class="rd-import">
      <button type="button" class="primary" data-ri="pdf">${ic('doc')} PDF'den oluştur</button>
      <button type="button" data-ri="file" title="Birden fazla dosya aynı anda seçilebilir">JSON dosyası seç</button>
      <button type="button" data-ri="sample">${ic('flask')} Örnek testi ekle</button>
      <button type="button" data-ri="prompt" title="PDF'i JSON'a çevirmesi için bir yapay zekâya verilecek komut">${ic('clipboard')} PDF → JSON komutunu kopyala</button>
    </div>
    <label>ya da JSON'u buraya yapıştır<textarea name="json" rows="5" placeholder='{"format": "kelime-reading", "title": "...", "parts": [ ... ]}'></textarea></label>
    <input type="file" accept=".json,application/json" multiple hidden id="ri-file">
    <div class="modal-actions">
      <button type="button" data-close>Vazgeç</button>
      <button type="submit" class="primary">Ekle</button>
    </div>`, {
    onSubmit: (f) => {
      const text = f.json.value.trim();
      if (!text) { toast('JSON yapıştır ya da bir dosya seç.', 'info'); return false; }
      addReading(text);
    },
  });
  const add = (txt) => { closeModal(); addReading(txt); };
  form.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-ri]')?.dataset.ri;
    if (act === 'pdf') { closeModal(); pdfImportModal(); return; }
    if (act === 'file') $('#ri-file', form).click();
    else if (act === 'sample') {
      const r = await fetch('content/reading-sample.json').catch(() => null);
      if (!r?.ok) { toast('Örnek test yüklenemedi.', 'error'); return; }
      add(await r.text());
    } else if (act === 'prompt') {
      navigator.clipboard?.writeText(READING_PROMPT).then(() => toast('Komut kopyalandı. PDF ile birlikte bir yapay zekâya ver; çıkan JSON\'u buraya yapıştır.', 'success', 5000));
    }
  });
  $('#ri-file', form).addEventListener('change', async (e) => {
    const files = [...(e.target.files || [])];
    if (files.length === 1) add(await files[0].text());
    else if (files.length) { closeModal(); addReadingFiles(await Promise.all(files.map((f) => f.text()))); }
  });
}

function addReading(text) {
  let content;
  try { content = normalizeReading(text, { lenient: true }); } catch (e) {
    toast(e instanceof SyntaxError ? 'JSON okunamadı; biçim hatalı.' : e.message, 'error', 6000);
    return;
  }
  if (content.kind === 'writing') { toast(`“${content.title}” bir Writing testi; Deneme sınavı sayfasından ekle.`, 'error', 6000); return; }
  const r = store.createReading(content);
  const noKey = allQuestions(content).filter((q) => !hasKey(q)).reduce((a, q) => a + qCount(q), 0);
  toast(`“${r.title}” eklendi: ${content.parts.length} part, ${totalQuestions(content)} soru${noKey ? ` (${noKey} sorunun cevap anahtarı yok)` : ''}.`, 'success', 5000);
  openReading(r.id);
}

/** Birden fazla okuma testi dosyasını ekler; aynı başlıklı test zaten varsa atlar. */
function addReadingFiles(texts) {
  const have = new Set(store.listReadings().map((t) => t.title));
  let added = 0;
  let skipped = 0;
  const errors = [];
  for (const text of texts) {
    let content;
    try { content = normalizeReading(text, { lenient: true }); } catch (e) {
      errors.push(e instanceof SyntaxError ? 'JSON okunamadı' : e.message);
      continue;
    }
    if (content.kind === 'listening') { errors.push(`“${content.title}” bir listening testi; Listening bölümünden ekle`); continue; }
    if (content.kind === 'writing') { errors.push(`“${content.title}” bir Writing testi; Deneme sınavı sayfasından ekle`); continue; }
    if (have.has(content.title)) { skipped++; continue; }
    store.createReading(content);
    have.add(content.title);
    added++;
  }
  const msg = `${added} test eklendi${skipped ? `, ${skipped} test zaten vardı` : ''}.${errors.length ? ` Eklenemeyen: ${errors.join('; ')}` : ''}`;
  toast(msg, errors.length ? 'error' : 'success', errors.length ? 8000 : 4000);
  showReadings();
}

const READING_PROMPT = `Ekteki IELTS Academic Reading testini aşağıdaki JSON biçimine çevir. Sadece JSON döndür.
Metinleri ve soruları AYNEN aktar; paragraf harflerini (A, B, C…) "label" alanına yaz. Cevap anahtarı varsa "answer" alanlarını ondan doldur.
{
  "format": "kelime-reading", "title": "Kitap adı · Test no", "minutes": 60,
  "parts": [{
    "title": "Part 1", "passage_title": "Metin başlığı", "passage_subtitle": "",
    "passage": [{ "label": "A", "text": "Paragraf metni" }],
    "groups": [
      { "type": "tfng", "instructions": "Soru grubunun yönergesi (aynen)", "questions": [{ "n": 1, "text": "İfade", "answer": "TRUE" }] },
      { "type": "ynng", "instructions": "…", "questions": [{ "n": 2, "text": "…", "answer": "NOT GIVEN" }] },
      { "type": "mcq", "instructions": "…", "questions": [{ "n": 3, "text": "Soru", "options": [{ "key": "A", "text": "…" }], "answer": "B" }] },
      { "type": "mcq_multi", "instructions": "Choose TWO letters, A–E.", "questions": [{ "n": [4, 5], "text": "Soru", "options": [{ "key": "A", "text": "…" }], "answer": ["B", "D"] }] },
      { "type": "matching", "instructions": "…", "options": [{ "key": "i", "text": "Başlık" }], "questions": [{ "n": 6, "text": "Paragraph B", "answer": "iv" }] },
      { "type": "gap", "instructions": "Complete the summary… NO MORE THAN TWO WORDS…", "title": "Özet başlığı",
        "template": "Metin {{7}} devam {{8}} …", "questions": [{ "n": 7, "answer": "kelime" }, { "n": 8, "answer": "colour/color" }] },
      { "type": "gap", "instructions": "Complete the sentences…", "questions": [{ "n": 9, "text": "Cümle ___ devamı.", "answer": "kelime" }] },
      { "type": "gap", "instructions": "Complete the table…", "table": { "headers": ["…", "…"], "rows": [["…", "{{10}}"]] }, "questions": [{ "n": 10, "answer": "…" }] },
      { "type": "gap", "instructions": "Complete the summary using the list of words, A–H…", "options": [{ "key": "A", "text": "kelime" }], "template": "… {{11}} …", "questions": [{ "n": 11, "answer": "C" }] },
      { "type": "short", "instructions": "Answer the questions… NO MORE THAN THREE WORDS…", "questions": [{ "n": 12, "text": "Soru?", "answer": "cevap" }] }
    ]
  }]
}
Kurallar: soru numaraları testteki gibi 1–40; "matching" için seçenek listesi grubun "options" alanında; metin cevaplarında alternatifleri "/" ile ayır, isteğe bağlı kelimeyi parantez içine al ("(the) river").`;

/* ---- test sayfası */

function openReading(id) {
  const t = store.getReading(id);
  if (!t) return showReadings();
  if (t.content.kind === 'writing') return showMocks(); // Writing soruları deneme sınavında açılır
  leaveStudy();
  state.view = 'reading';
  state.readingId = id;
  if (reading.id !== id) Object.assign(reading, { id, part: 0, checked: !!t.result, pane: t.content.kind === 'listening' ? 'questions' : 'text' });
  reading.answers = { ...(t.answers || {}) }; // ekrandaki cevapların tek kaynağı; kaydetme bundan yapılır
  document.body.classList.remove('menu-open');
  renderSidebar();
  setTitle(t.title);
  const c = t.content;
  main.innerHTML = `
    <div class="rd-page">
      <header class="rd-bar">
        <button class="icon-btn head-btn" data-act="test-list" title="Testlere dön (Esc)" aria-label="Testlere dön">${ICON.back.replace(/width="16" height="16"[^>]*/, '')}</button>
        <b class="rd-title" title="${esc(t.title)}">${esc(t.title)}</b>
        <div class="seg rd-parts" role="tablist">${c.parts.map((p, i) => `<button type="button" role="tab" data-rd-part="${i}">${esc(p.title)}</button>`).join('')}</div>
        <span class="spacer"></span>
        <span class="rd-progress muted" id="rd-progress"></span>
        <button type="button" data-act="reading-timer" id="rd-timer-btn" ${c.kind === 'listening' ? 'hidden' : ''}></button>
        <button type="button" class="primary" data-act="reading-check" id="rd-check"></button>
        <div class="menu-wrap">
          <button class="icon-btn head-btn" data-act="deck-menu" title="Test işlemleri" aria-label="Test işlemleri" aria-haspopup="menu">${ICON.gear}</button>
          <div class="menu-pop hidden" id="deck-menu" role="menu">
            <button role="menuitem" data-act="reading-reset">${ICON.undo}<span>Cevapları sıfırla</span></button>
            <button role="menuitem" data-act="reading-rename">${ICON.edit}<span>Adını değiştir</span></button>
            <hr>
            <button role="menuitem" class="danger" data-act="reading-delete">${ICON.trash}<span>Testi sil</span></button>
          </div>
        </div>
      </header>
      ${c.kind === 'listening' ? '<div class="ls-bar" id="ls-bar"></div>' : ''}
      <div class="seg rd-panes ${c.kind === 'listening' ? 'hidden' : ''}" role="tablist">
        <button type="button" data-rd-pane="text">${ic('doc')} ${c.kind === 'listening' ? 'Transkript' : 'Metin'}</button>
        <button type="button" data-rd-pane="questions">${ic('note')} Sorular</button>
      </div>
      <div class="rd-split ${c.kind === 'listening' ? 'no-passage' : ''}" id="rd-split">
        <section class="rd-passage" id="rd-passage" lang="en">${c.parts.map((p, i) => `
          <article class="rd-part" data-part="${i}">
            ${p.passage_title ? `<h2>${esc(p.passage_title)}</h2>` : ''}
            ${p.passage_subtitle ? `<p class="rd-sub">${esc(p.passage_subtitle)}</p>` : ''}
            ${p.passage.map((x) => `<p class="rd-para">${x.label ? `<b class="rd-label">${esc(x.label)}</b>` : ''}<span>${esc(x.text)}</span></p>`).join('')}
          </article>`).join('')}
        </section>
        <section class="rd-questions" id="rd-questions" lang="en">${c.parts.map((p, i) => `
          <div class="rd-part" data-part="${i}">${p.groups.map((g) => readingGroupHtml(g, t.answers || {})).join('')}
            ${i < c.parts.length - 1 ? `<button type="button" class="rd-next" data-rd-part="${i + 1}">${esc(c.parts[i + 1].title)} →</button>` : ''}
          </div>`).join('')}
        </section>
      </div>
    </div>`;
  const qBox = $('#rd-questions');
  const onAnswer = (e) => {
    const el = e.target;
    const key = el.dataset.q;
    if (!key) return;
    const answers = reading.answers;
    if (el.type === 'checkbox') {
      const boxes = $$(`input[type=checkbox][data-q="${key}"]`, qBox);
      const max = Number(el.dataset.max) || boxes.length;
      let picked = boxes.filter((b) => b.checked).map((b) => b.value);
      if (picked.length > max) { el.checked = false; picked = picked.filter((v) => v !== el.value); toast(`En fazla ${max} seçenek.`, 'info', 1500); }
      answers[key] = picked;
    } else {
      answers[key] = el.value;
    }
    if (el.tagName === 'INPUT' && el.type === 'text') el.style.width = `${Math.max(8, el.value.length + 2)}ch`;
    clearTimeout(reading.saveTimer);
    // yazarken yarım saniyede bir, seçimlerde hemen kaydedilir
    if (el.type === 'text') reading.saveTimer = setTimeout(() => store.saveReadingAnswers(id, { ...answers }), 500);
    else store.saveReadingAnswers(id, { ...answers });
    renderReadingBar();
  };
  qBox.addEventListener('change', onAnswer);
  qBox.addEventListener('input', (e) => { if (e.target.type === 'text') onAnswer(e); });
  $('.rd-page').addEventListener('click', (e) => {
    const part = e.target.closest('[data-rd-part]')?.dataset.rdPart;
    if (part !== undefined) { reading.part = Number(part); showReadingPart(); return; }
    const pane = e.target.closest('[data-rd-pane]')?.dataset.rdPane;
    if (pane) { reading.pane = pane; showReadingPart(); }
  });
  setupPassageTools($('#rd-passage'));
  if (c.kind === 'listening') {
    $('#ls-bar').addEventListener('click', listeningBarClick);
    $('#ls-bar').addEventListener('input', listeningBarInput);
  }
  showReadingPart();
  if (c.kind === 'listening') listeningOpen(t);
  renderReadingMarks();
  renderReadingBar();
  mockReadingOpen(t); // denemedeki testse kontroller gizlenir, deneme çubuğu eklenir
}

function readingGroupHtml(g, answers) {
  const nums = g.questions.flatMap((q) => (Array.isArray(q.n) ? q.n : [q.n]));
  const range = nums.length > 1 ? `Questions ${Math.min(...nums)}–${Math.max(...nums)}` : `Question ${nums[0]}`;
  const val = (q) => answers[qKey(q)] ?? '';
  const textInput = (q) => `<input type="text" class="rd-gap" data-q="${qKey(q)}" value="${esc(val(q))}" style="width:${Math.max(8, String(val(q)).length + 2)}ch" autocomplete="off" spellcheck="false" aria-label="Soru ${qLabel(q)}">`;
  const choice = (q, opts) => `<select class="rd-select" data-q="${qKey(q)}" aria-label="Soru ${qLabel(q)}">
      <option value=""></option>${opts.map((o) => `<option value="${esc(o.key)}" ${String(val(q)) === String(o.key) ? 'selected' : ''}>${esc(o.key)}</option>`).join('')}</select>`;
  const gapField = (q) => (g.options ? choice(q, g.options) : textInput(q));
  const numTag = (q) => `<b class="rd-n" data-mark="${qKey(q)}">${qLabel(q)}</b>`;
  let body = '';
  if (g.type === 'tfng' || g.type === 'ynng') {
    body = g.questions.map((q) => `<div class="rd-q">${numTag(q)}<div><p>${esc(q.text)}</p>
      <div class="rd-tf">${TFNG[g.type].map((o) => `<label><input type="radio" name="q${qKey(q)}" data-q="${qKey(q)}" value="${o}" ${val(q) === o ? 'checked' : ''}><span>${o}</span></label>`).join('')}</div></div></div>`).join('');
  } else if (g.type === 'mcq' || g.type === 'mcq_multi') {
    body = g.questions.map((q) => {
      const opts = q.options || g.options || [];
      const multi = Array.isArray(q.n);
      const picked = multi ? (val(q) || []) : [val(q)];
      return `<div class="rd-q">${numTag(q)}<div><p>${esc(q.text || '')}</p>
        <div class="rd-opts">${opts.map((o) => `<label><input type="${multi ? 'checkbox' : 'radio'}" name="q${qKey(q)}" data-q="${qKey(q)}" ${multi ? `data-max="${q.n.length}"` : ''} value="${esc(o.key)}" ${picked.includes(o.key) ? 'checked' : ''}><b>${esc(o.key)}</b><span>${esc(o.text)}</span></label>`).join('')}</div></div></div>`;
    }).join('');
  } else if (g.type === 'matching') {
    // harita/plan etiketlemede seçenekler sadece harflerdir (metinleri görselde); boş liste gösterilmez
    const optList = (g.options || []).some((o) => o.text) ? `<div class="rd-optlist">${(g.options || []).map((o) => `<div><b>${esc(o.key)}</b><span>${esc(o.text)}</span></div>`).join('')}</div>` : '';
    body = `${optList}
      ${g.questions.map((q) => `<div class="rd-q rd-q-inline">${numTag(q)}<p>${esc(q.text || '')}</p>${choice(q, g.options || [])}</div>`).join('')}`;
  } else if (g.type === 'gap') {
    const byN = new Map(g.questions.map((q) => [String(q.n), q]));
    const fill = (txt) => esc(txt).replace(/\{\{(\d+)\}\}/g, (m, n) => {
      const q = byN.get(n);
      return q ? `<span class="rd-inline">${numTag(q)}${gapField(q)}</span>` : m;
    });
    const wordBox = g.options ? `<div class="rd-optlist rd-wordbox">${g.options.map((o) => `<div><b>${esc(o.key)}</b><span>${esc(o.text)}</span></div>`).join('')}</div>` : '';
    if (g.template) {
      body = `${g.title ? `<h4 class="rd-gtitle">${esc(g.title)}</h4>` : ''}<div class="rd-template">${g.template.split(/\n+/).map((line) => `<p>${fill(line)}</p>`).join('')}</div>${wordBox}`;
    } else if (g.table) {
      body = `${g.title ? `<h4 class="rd-gtitle">${esc(g.title)}</h4>` : ''}<div class="table-wrap"><table class="rd-table">
        ${g.table.headers ? `<thead><tr>${g.table.headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>` : ''}
        <tbody>${(g.table.rows || []).map((r) => `<tr>${r.map((cell) => `<td>${fill(String(cell))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>${wordBox}`;
    } else {
      body = wordBox + g.questions.map((q) => {
        const t = esc(q.text || '');
        const html = /_{3,}|…{1,}|\.{4,}/.test(q.text || '') ? t.replace(/_{3,}|…{1,}|\.{4,}/, gapField(q)) : `${t} ${gapField(q)}`;
        return `<div class="rd-q rd-q-inline">${numTag(q)}<p>${html}</p></div>`;
      }).join('');
    }
  } else if (g.type === 'short') {
    body = g.questions.map((q) => `<div class="rd-q rd-q-inline">${numTag(q)}<p>${esc(q.text || '')}</p>${textInput(q)}</div>`).join('');
  }
  return `<section class="rd-group">
    <h3>${range}</h3>
    ${g.instructions ? `<p class="rd-instr">${esc(g.instructions)}</p>` : ''}
    ${/^data:image\/(jpeg|png|webp);base64,/.test(g.image || '') ? `<img class="rd-img" src="${g.image}" alt="Soru görseli">` : ''}
    ${body}
  </section>`;
}

/** Okuma sayfasından çıkarken (ya da uygulama arka plana geçerken) bekleyen cevap kaydı hemen yazılır. */
function flushReading() {
  if (!reading.saveTimer || !reading.id) return;
  clearTimeout(reading.saveTimer);
  reading.saveTimer = null;
  if (store.getReading(reading.id)) store.saveReadingAnswers(reading.id, { ...reading.answers });
}

function showReadingPart() {
  if ($('#ls-bar')) listeningPart(reading.part);
  $$('.rd-part').forEach((el) => el.classList.toggle('hidden', Number(el.dataset.part) !== reading.part));
  $$('[data-rd-part]').forEach((b) => b.classList.toggle('on', !b.classList.contains('rd-next') && Number(b.dataset.rdPart) === reading.part));
  $('#rd-split')?.setAttribute('data-pane', reading.pane);
  $$('[data-rd-pane]').forEach((b) => b.classList.toggle('on', b.dataset.rdPane === reading.pane));
  $('#rd-passage')?.scrollTo({ top: 0 });
  $('#rd-questions')?.scrollTo({ top: 0 });
}

function renderReadingBar() {
  const t = store.getReading(reading.id);
  if (!t || !$('#rd-progress')) return;
  const answered = allQuestions(t.content).reduce((a, q) => {
    const v = reading.answers[qKey(q)];
    return a + (Array.isArray(v) ? Math.min(v.length, qCount(q)) : (String(v ?? '').trim() ? 1 : 0));
  }, 0);
  const total = totalQuestions(t.content);
  $('#rd-progress').textContent = reading.checked && t.result
    ? `${t.result.score}/${t.result.total} doğru${t.result.band ? ` · Band ${t.result.band.toFixed(1)}` : ''}`
    : `${answered}/${total} cevaplandı`;
  $('#rd-check').innerHTML = reading.checked ? `${ic('refresh')} Tekrar çöz`
    : isListening(t) && listeningExamRunning() ? `${ic('check')} Sınavı bitir` : `${ic('check')} Kontrol et`;
  renderReadingTimerBtn();
}

function renderReadingTimerBtn() {
  const btn = $('#rd-timer-btn');
  if (!btn) return;
  const t = store.getReading(reading.id);
  btn.innerHTML = timer.status === 'idle' ? `${ic('timer')} ${t?.content.minutes || 60} dk` : `${ic('timer')} ${fmtClock(timerShown())}`;
  btn.title = timer.status === 'idle' ? 'Sınav süresini başlat (çalışma süresine de eklenir)' : 'Çalışma sayacı';
}

/** Kontrol edildiyse her sorunun yanında ✓/✗ ve doğru cevap; değilse işaretler kaldırılır. */
function renderReadingMarks() {
  const t = store.getReading(reading.id);
  const box = $('#rd-questions');
  if (!t || !box) return;
  box.classList.toggle('checked', reading.checked);
  if (isListening(t)) {
    // Listening'de transkript yalnızca cevaplar kontrol edildikten sonra açılır
    $('.rd-panes')?.classList.toggle('hidden', !reading.checked);
    $('#rd-split')?.classList.toggle('no-passage', !reading.checked);
    if (!reading.checked && reading.pane !== 'questions') { reading.pane = 'questions'; showReadingPart(); }
  }
  $$('.rd-correct', box).forEach((el) => el.remove());
  const qs = new Map(allQuestions(t.content).map((q) => [qKey(q), q]));
  $$('[data-mark]', box).forEach((el) => {
    el.classList.remove('ok', 'bad', 'half', 'nokey');
    if (!reading.checked || !t.result) return;
    const q = qs.get(el.dataset.mark);
    if (!hasKey(q)) { el.classList.add('nokey'); el.title = 'Cevap anahtarı yok'; return; }
    const got = t.result.marks?.[el.dataset.mark] ?? 0;
    el.classList.add(got >= qCount(q) ? 'ok' : got > 0 ? 'half' : 'bad');
    if (got < qCount(q)) {
      // boşluk içindeyse kutunun yanına, değilse soru metninin sonuna
      const host = el.parentElement.classList.contains('rd-inline') ? el.parentElement : el.parentElement.querySelector(':scope > div, :scope > p') || el.parentElement;
      host.insertAdjacentHTML('beforeend', `<span class="rd-correct" title="Doğru cevap">${ic('check', 'Doğru cevap')} ${esc(correctText(q))}</span>`);
    }
  });
  $$('input, select', box).forEach((el) => { el.disabled = reading.checked; });
}

function checkReading() {
  const t = store.getReading(reading.id);
  if (!t) return;
  if (reading.checked) {
    reading.checked = false;
    renderReadingMarks();
    renderReadingBar();
    return;
  }
  clearTimeout(reading.saveTimer);
  const answers = { ...reading.answers };
  store.saveReadingAnswers(t.id, answers);
  const result = readingResult(t.content, answers);
  if (!result.total) { toast('Bu testin cevap anahtarı yok; kontrol edilecek soru bulunamadı.', 'info', 5000); return; }
  store.saveReadingResult(t.id, result);
  reading.checked = true;
  renderReadingMarks();
  renderReadingBar();
  if (timer.status === 'running' && timer.mode === 'countdown') timerPause();
  toast(`${result.score}/${result.total} doğru${result.band ? ` · tahmini Band ${result.band.toFixed(1)}` : ''}. Yanlışların yanında doğru cevaplar gösteriliyor.`, 'success', 6000);
}

/* ---- metinde seçim: vurgula ya da kelimeyi desteye ekle */

function setupPassageTools(box) {
  const pop = document.createElement('div');
  pop.className = 'rd-pop hidden';
  pop.innerHTML = `<button type="button" data-rp="mark">${ic('pen')} Vurgula</button><button type="button" data-rp="unmark" class="hidden">Vurguyu kaldır</button><button type="button" data-rp="word">${ic('plus')} Desteye ekle</button>`;
  document.body.append(pop);
  let range = null;
  let markEl = null;
  const hide = () => { pop.classList.add('hidden'); range = null; markEl = null; };
  const show = (rect) => {
    pop.classList.remove('hidden');
    const w = pop.offsetWidth;
    pop.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, rect.left + rect.width / 2 - w / 2))}px`;
    pop.style.top = `${Math.max(8, rect.top - pop.offsetHeight - 8)}px`;
  };
  const onSelect = () => {
    const sel = getSelection();
    if (!sel || sel.isCollapsed || !box.contains(sel.anchorNode) || !box.contains(sel.focusNode)) return;
    const text = sel.toString().trim();
    if (!text) return;
    range = sel.getRangeAt(0).cloneRange();
    markEl = null;
    $('[data-rp=unmark]', pop).classList.add('hidden');
    $('[data-rp=mark]', pop).classList.remove('hidden');
    $('[data-rp=word]', pop).classList.toggle('hidden', text.split(/\s+/).length > 5 || text.length > 60);
    show(range.getBoundingClientRect());
  };
  box.addEventListener('mouseup', () => setTimeout(onSelect, 0));
  box.addEventListener('touchend', () => setTimeout(onSelect, 300));
  box.addEventListener('click', (e) => {
    const m = e.target.closest('mark.rd-hl');
    if (!m || !getSelection().isCollapsed) return;
    markEl = m;
    range = null;
    $('[data-rp=unmark]', pop).classList.remove('hidden');
    $('[data-rp=mark]', pop).classList.add('hidden');
    $('[data-rp=word]', pop).classList.add('hidden');
    show(m.getBoundingClientRect());
  });
  box.addEventListener('scroll', hide);
  document.addEventListener('mousedown', (e) => { if (!pop.contains(e.target) && !box.contains(e.target)) hide(); });
  pop.addEventListener('mousedown', (e) => e.preventDefault()); // seçim kaybolmasın
  pop.addEventListener('click', (e) => {
    const act = e.target.closest('[data-rp]')?.dataset.rp;
    if (act === 'mark' && range) {
      try {
        const m = document.createElement('mark');
        m.className = 'rd-hl';
        m.append(range.extractContents());
        range.insertNode(m);
      } catch { /* seçim birden çok paragrafa yayılıyorsa */ }
      getSelection().removeAllRanges();
    } else if (act === 'unmark' && markEl) {
      markEl.replaceWith(...markEl.childNodes);
    } else if (act === 'word' && range) {
      const word = range.toString().trim().replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
      getSelection().removeAllRanges();
      if (word) addWordModal(word);
    }
    hide();
  });
  // sayfadan çıkınca açılır menü de kalksın
  const obs = new MutationObserver(() => { if (!document.body.contains(box)) { pop.remove(); obs.disconnect(); } });
  obs.observe(main, { childList: true });
}

/** Okurken seçilen kelimeyi bir desteye ekler (anlamı arkada yapay zekâyla). */
function addWordModal(word) {
  const decks = store.getDecks().filter((d) => d.role !== 'viewer');
  if (!decks.length) { toast('Önce bir deste oluştur.', 'info'); return; }
  const last = decks.find((d) => d.id === prefs.readingDeck) || decks.find((d) => d.language === 'en') || decks[0];
  openModal(`
    <h2>Kelimeyi desteye ekle</h2>
    <label>Kelime<input name="word" value="${esc(word)}" maxlength="120" autofocus></label>
    <label>Deste<select name="deck">${decks.map((d) => `<option value="${d.id}" ${d.id === last.id ? 'selected' : ''}>${esc(d.name)} · ${esc(langName(d.language))}</option>`).join('')}</select></label>
    <p class="muted" style="font-size:12.5px">${sync.user() ? 'Türkçe anlamı, örnek cümlesi ve eş anlamlıları yapay zekâ arkada hazırlar; okumaya devam edebilirsin.' : 'Giriş yapmadığın için kelime anlamsız eklenir; anlamını sonra kendin yazabilirsin.'}</p>
    <div class="modal-actions">
      <button type="button" data-close>Vazgeç</button>
      <button type="submit" class="primary">Ekle</button>
    </div>`, {
    onSubmit: (f) => {
      const w = f.word.value.trim();
      const deck = deckById(f.deck.value);
      if (!w || !deck) return false;
      prefs.readingDeck = deck.id;
      savePrefs();
      addWordsToDeck(deck, [w]);
    },
  });
}

/* =========================================================== uzaktan gelen değişiklikler */

let remoteTimer = null;
let remoteDirty = false;
function onRemoteChange() {
  remoteDirty = true;
  clearTimeout(remoteTimer);
  remoteTimer = setTimeout(() => {
    refreshDecks();
    renderTimer();
    refreshStudyTime();
    if (modalOpen()) return;
    remoteDirty = false;
    if (state.view === 'deck') {
      if (!deckById(state.deckId)) { toast('Bu desteye artık erişimin yok.', 'info'); showHome(); return; }
      if (document.activeElement?.id === 'card-search') loadCards(); else renderDeck();
    } else if (state.view === 'essays') {
      showEssays();
    } else if (state.view === 'readings') {
      showReadings();
    } else if (state.view === 'listenings') {
      showListenings();
    } else if (state.view === 'mocks') {
      showMocks();
    } else if (state.view === 'decks') {
      showDecks();
    } else if (state.view === 'fsp' || state.view === 'fsp-run') {
      fspRemote();
    } else if (state.view === 'reading') {
      if (!store.getReading(state.readingId)) { toast('Bu test başka bir cihazda silindi.', 'info'); showTestList(); return; }
      // cevaplar yazılırken sayfa baştan çizilmez (vurgular ve kaydırma yeri korunur)
    } else if (state.view === 'essay') {
      // Yazarken ekranı yenileme; sadece başka cihazda değiştiyse ve şu an yazılmıyorsa
      if (!store.getEssay(state.essayId)) { toast('Bu yazı başka bir cihazda silindi.', 'info'); showEssays(); return; }
      // Kendi kaydımız sunucudan geri geldiğinde ya da sadece rapor/görsel değiştiğinde sayfayı baştan çizme:
      // açık soru kutusu, kaydırma yeri ve odak korunur.
      const e = store.getEssay(state.essayId);
      const same = $('#es-body')?.value === e.body && $('#es-title')?.value === e.title
        && $('#es-prompt')?.value === e.prompt && $('#es-task')?.value === e.task;
      const active = document.activeElement;
      const editingPrompt = $('#es-prompt-box')?.classList.contains('editing') && e.prompt;
      if (same || editingPrompt) { renderEssayReport(); renderEssayImage(state.essayId); }
      else if (!active || !['es-body', 'es-title', 'es-prompt'].includes(active.id)) openEssay(state.essayId);
    } else if (state.view === 'home') {
      refreshHome();
    } else if (state.view === 'study') {
      if (!deckById(state.deckId)) { toast('Bu desteye artık erişimin yok.', 'info'); showHome(); return; }
      const s = state.study;
      const cur = s?.res.card && store.listCards(state.deckId, '', Infinity).cards.find((c) => c.id === s.res.card.id);
      if (s?.res.card && !cur) { showStudyCard(store.nextCard(state.deckId)); return; }
      if (s?.res.card && cur) { s.res.card = { ...s.res.card, ...cur, state: s.res.card.state }; }
      if (s && !s.res.card) { showStudyCard(store.nextCard(state.deckId)); return; }
      renderStudy();
    }
  }, 150);
}

/* =========================================================== olaylar */

/* ---------- IELTS menüsü: fareyle üzerine gelince, dokunma/klavyede tıklayınca açılır ---------- */

let ieltsTimer = 0;
let ieltsByHover = false;
const ieltsOpen = () => !$('#ielts-pop').classList.contains('hidden');

function toggleIelts(open) {
  clearTimeout(ieltsTimer);
  const pop = $('#ielts-pop');
  const btn = $('#nav-ielts');
  pop.classList.toggle('hidden', !open);
  btn.setAttribute('aria-expanded', String(open));
  document.body.classList.toggle('ielts-open', open); // gizlenebilir çubuk menü açıkken kapanmasın
  if (!open) { ieltsByHover = false; return; }
  // Masaüstünde düğmenin hizasında durur, ekranın altına taşmaz (telefonda yeri CSS'te)
  const top = Math.min(btn.getBoundingClientRect().top, innerHeight - pop.offsetHeight - 8);
  pop.style.setProperty('--ielts-top', `${Math.max(8, top)}px`);
}

function initIeltsMenu() {
  const pop = $('#ielts-pop');
  const btn = $('#nav-ielts');
  for (const el of [btn, pop]) {
    el.addEventListener('pointerenter', (e) => {
      if (e.pointerType !== 'mouse') return;
      clearTimeout(ieltsTimer);
      if (!ieltsOpen()) { toggleIelts(true); ieltsByHover = true; }
    });
    // Kısa gecikme: fare düğmeden menüye geçerken menü kapanmasın
    el.addEventListener('pointerleave', (e) => {
      if (e.pointerType !== 'mouse') return;
      clearTimeout(ieltsTimer);
      ieltsTimer = setTimeout(() => toggleIelts(false), 250);
    });
    el.addEventListener('focusout', (e) => {
      const to = e.relatedTarget;
      if (to && !pop.contains(to) && !btn.contains(to)) toggleIelts(false);
    });
  }
  addEventListener('resize', () => { if (ieltsOpen()) toggleIelts(false); });
}

const deckMenu = () => $('#deck-menu');
const deckMenuOpen = () => deckMenu() && !deckMenu().classList.contains('hidden');
function toggleDeckMenu(open) {
  const m = deckMenu();
  if (!m) return;
  m.classList.toggle('hidden', !open);
  $('[data-act=deck-menu]')?.setAttribute('aria-expanded', String(open));
  if (open) m.querySelector('button')?.focus({ preventScroll: true });
}

/** Deneme sürerken tıklanan öğe izinli mi? data-deck / data-essay / data-reading gezinmeleri de kapalı. */
function mockAllowedEl(el) {
  if (!mockActive()) return true;
  return !el.dataset.deck && !el.dataset.essay && !el.dataset.reading && !el.dataset.card && mockActAllowed(el.dataset.act);
}

document.addEventListener('click', (e) => {
  // Deste menüsü: ⚙ dışında bir yere (ya da bir seçeneğe) tıklanınca kapanır
  if (deckMenuOpen() && !e.target.closest('[data-act=deck-menu]')) toggleDeckMenu(false);
  if (ieltsOpen() && !e.target.closest('#nav-ielts')) toggleIelts(false);
  const chkCell = e.target.closest('td.chk, th.chk');
  if (chkCell) {
    if (e.target.tagName !== 'INPUT') chkCell.querySelector('input')?.click();
    return;
  }
  const el = e.target.closest('[data-act], [data-deck], [data-card], [data-essay], [data-reading]');
  if (!el || (el.closest('#modal-root') && !el.dataset.act)) return;
  if (!mockAllowedEl(el)) return; // deneme sürerken gezinme kilitli
  if (el.dataset.act?.startsWith('mock-')) return guard(() => mockAct(el.dataset.act, el));
  if (el.dataset.deck) return guard(() => openDeck(el.dataset.deck));
  if (el.dataset.essay) return guard(() => openEssay(el.dataset.essay));
  if (el.dataset.reading) return guard(() => openReading(el.dataset.reading));
  if (el.dataset.card && !el.dataset.act) {
    const card = state.cards.get(el.dataset.card);
    if (card) cardForm(card, state.deckId, () => { refreshDecks(); renderDeck(); });
    return;
  }
  const deck = deckById(state.deckId);
  const act = el.dataset.act;
  if (act !== 'menu') document.body.classList.remove('menu-open');
  guard(async () => {
    switch (act) {
      case 'menu': document.body.classList.toggle('menu-open'); break;
      case 'deck-menu': toggleDeckMenu(!deckMenuOpen()); break;
      case 'ielts-menu':
        // Fareyle üzerine gelince zaten açıldı; ilk tıklama onu kapatmasın
        if (ieltsByHover) ieltsByHover = false; else toggleIelts(!ieltsOpen());
        if (e.detail === 0 && ieltsOpen()) $('#ielts-pop .nav-btn').focus(); // klavyeyle açıldı
        break;
      case 'menu-close': break;
      case 'home': showHome(); break;
      case 'decks': showDecks(); break;
      case 'settings': settingsModal(); break;
      case 'study-next': {
        // En çok kart bekleyen deste açılır ve çalışma başlar
        const d = [...state.decks].sort((a, b) => (b.new + b.learn + b.review) - (a.new + a.learn + a.review))[0];
        if (d) { openDeck(d.id); await startStudy(); }
        break;
      }
      case 'new-deck': deckForm(); break;
      case 'import': await importFlow(state.view === 'home' ? null : state.deckId); break;
      case 'import-into': await importFlow(state.deckId); break;
      case 'join': joinModal(); break;
      case 'account': accountModal(); break;
      case 'rail-toggle': prefs.railHidden = !prefs.railHidden; savePrefs(); applyRail(); break;
      case 'theme': {
        const order = ['system', 'light', 'dark'];
        prefs.theme = order[(order.indexOf(prefs.theme || 'system') + 1) % 3];
        savePrefs(); applyTheme(); break;
      }
      case 'speech-settings': speechSettingsModal(); break;
      case 'timer': timerModal(); break;
      case 'essays': showEssays(); break;
      case 'readings': flushReading(); showReadings(); break;
      case 'listenings': flushReading(); showListenings(); break;
      case 'mocks': flushReading(); showMocks(); break;
      case 'test-list': flushReading(); showTestList(); break;
      case 'listening-import': $('#ls-file')?.click(); break;
      case 'fsp': await showFsp(); break;
      case 'speaking': await showSpeaking(); break;
      case 'german': await showGerman(); break;
      case 'admin': closeModal(); await showAdmin(); break;
      case 'reading-import': readingImportModal(); break;
      case 'reading-check':
        if (isListening(store.getReading(state.readingId)) && !(await listeningBeforeCheck())) break;
        checkReading();
        break;
      case 'reading-timer': {
        if (timer.status !== 'idle') { timerModal(); break; }
        timer.mode = 'countdown';
        timer.planned = Math.min(180, store.getReading(state.readingId)?.content.minutes || 60);
        timerStart();
        toast(`${timer.planned} dakikalık sınav süresi başladı.`, 'success');
        break;
      }
      case 'reading-reset':
        if (await confirmBox('Bu testteki tüm cevapların ve sonucun silinecek.', { ok: 'Sıfırla', danger: true })) {
          store.saveReadingAnswers(state.readingId, {});
          store.saveReadingResult(state.readingId, null);
          reading.checked = false;
          reading.id = null;
          openReading(state.readingId);
        }
        break;
      case 'reading-rename': {
        const cur = store.getReading(state.readingId);
        openModal(`<h2>Testin adı</h2><label>Ad<input name="title" value="${esc(cur.title)}" maxlength="200" autofocus></label>
          <div class="modal-actions"><button type="button" data-close>Vazgeç</button><button type="submit" class="primary">Kaydet</button></div>`, {
          onSubmit: (f) => { store.renameReading(cur.id, f.title.value); openReading(cur.id); },
        });
        break;
      }
      case 'reading-delete':
        if (await confirmBox('Bu test ve cevapların kalıcı olarak silinecek.', { ok: 'Sil', danger: true })) {
          const wasListening = isListening(store.getReading(state.readingId));
          store.deleteReading(state.readingId);
          if (wasListening) showListenings(); else showReadings();
        }
        break;
      case 'phrases': showPhrases(); break;
      case 'criteria': showCriteria(); break;
      case 'structures': showStructures(); break;
      case 'chat': if (chat.open) closeChat(); else showChat(); break;
      case 'chat-close': closeChat(); break;
      case 'json-help': jsonHelpModal(); break;
      case 'activity-more': activity.limit += 20; renderActivity(); break;
      case 'user-stats': await userStatsModal(el.dataset.peer, el.dataset.name, !!el.dataset.me); break;
      case 'chat-open':
        if (chat.open) openThread(el.dataset.peer);
        else showChat(el.dataset.peer, el.dataset.name);
        break;
      case 'chat-back': closeThread(); $('#chat-panel .chat-x').focus({ preventScroll: true }); break;
      case 'chat-more': await loadOlderMessages(); break;
      case 'chat-clear': await clearThread(); break;
      case 'essay-new': newEssayModal(); break;
      case 'essay-timer': {
        const t = ESSAY_TASKS[$('#es-task')?.value] || ESSAY_TASKS.task2;
        if (timer.status !== 'idle') { timerModal(); break; }
        timer.mode = 'countdown';
        timer.planned = t.minutes;
        timerStart();
        toast(`${t.minutes} dakikalık sınav süresi başladı. Süre dolunca uyarılacaksın.`, 'success');
        $('#es-body')?.focus();
        break;
      }
      case 'essay-report': await runEssayReport(); break;
      case 'lt-goto': grammarGoto(+el.dataset.i); break;
      case 'lt-fix': grammarFix(+el.dataset.i, +el.dataset.r); break;
      case 'lt-ignore': {
        const m = grammar.matches[+el.dataset.i];
        if (m) grammar.ignored.add(`${m.rule}|${m.text}`);
        renderGrammar();
        break;
      }
      case 'rp-goto': reportGoto(el.dataset.text); break;
      case 'vc-goto': selectInEssay(+el.dataset.o, +el.dataset.l); break;
      case 'essay-copy': {
        await navigator.clipboard.writeText($('#es-body').value);
        toast('Metin kopyalandı.', 'success', 1500);
        break;
      }
      case 'essay-export': {
        state.flushEssay?.();
        const es = store.getEssay(state.essayId);
        const name = (essayTitle(es).replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'essay').slice(0, 60);
        const parts = [es.title, es.prompt && `[Soru]\n${es.prompt}`, es.body, `— ${es.words} kelime`].filter(Boolean);
        const text = parts.join('\n\n');
        await download(`${name}.txt`, text);
        break;
      }
      case 'essay-delete':
        if (await confirmBox('Bu yazı kalıcı olarak silinecek.', { ok: 'Sil', danger: true })) {
          state.flushEssay = null;
          store.deleteEssay(state.essayId);
          showEssays();
        }
        break;
      case 'edit-deck': deckForm(deck); break;
      case 'share': await shareModal(deck); break;
      case 'history': await historyModal(deck); break;
      case 'delete-deck': {
        const owner = deck.role === 'owner';
        const msg = owner
          ? `“${deck.name}” destesi ve içindeki ${deck.total} kart kalıcı olarak silinecek${deck.shared ? '. Deste paylaşıldığı herkesten de kaldırılacak' : ''}.`
          : `“${deck.name}” destesinden ayrılacaksın. Bu destedeki çalışma ilerlemen silinecek; tekrar katılmak için paylaşım kodu gerekir.`;
        if (await confirmBox(msg, { ok: owner ? 'Desteyi sil' : 'Desteden ayrıl', danger: true })) {
          store.deleteDeck(deck.id);
          state.deckId = null;
          refreshDecks();
          showHome();
        }
        break;
      }
      case 'export': {
        const safe = deck.name.replace(/[^\p{L}\p{N} _-]+/gu, '_').trim() || 'deste';
        await download(`${safe}.json`, store.exportDeck(deck.id));
        break;
      }
      case 'ai-bulk': aiBulkModal(deck); break;
      case 'add-card': cardForm(null, state.deckId, () => { refreshDecks(); renderDeck(); }); break;
      case 'study': startStudy(); break;
      case 'back-deck': backToDeck(); break;
      case 'flip': flip(); break;
      case 'rate': rate(+el.dataset.r); break;
      case 'undo': undo(); break;
      case 'edit-current': editCurrent(); break;
      case 'speak': if (state.study?.res.card) speak(state.study.res.card.word, deck?.language); break;
      case 'speak-sentence': if (state.study?.res.card) speak(state.study.res.card.sentence, deck?.language); break;
      case 'bulk-clear': state.selected.clear(); loadCards(); break;
      case 'bulk-copy': copyCardsModal([...state.selected]); break;
      case 'bulk-reset':
        if (await confirmBox(`${state.selected.size} kartın çalışma ilerlemesi sıfırlanacak.`, { ok: 'Sıfırla' })) {
          store.resetCards([...state.selected]);
          state.selected.clear();
          refreshDecks(); renderDeck();
        }
        break;
      case 'bulk-delete':
        if (await confirmBox(`${state.selected.size} kart kalıcı olarak silinecek.`, { ok: 'Sil', danger: true })) {
          store.deleteCards([...state.selected]);
          state.selected.clear();
          refreshDecks(); renderDeck();
        }
        break;
      default: break;
    }
  });
});

document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.id === 'chk-all') {
    if (t.checked) state.cards.forEach((_, id) => state.selected.add(id)); else state.selected.clear();
    $$('input[data-chk]').forEach((c) => { c.checked = t.checked; c.closest('tr').classList.toggle('sel', t.checked); });
    renderBulk();
  } else if (t.dataset.chk) {
    const id = t.dataset.chk;
    if (t.checked) state.selected.add(id); else state.selected.delete(id);
    t.closest('tr').classList.toggle('sel', t.checked);
    renderBulk();
  }
});

document.addEventListener('keydown', (e) => {
  if (ieltsOpen() && e.key === 'Escape') {
    e.preventDefault();
    if ($('#ielts-pop').contains(document.activeElement)) $('#nav-ielts').focus();
    toggleIelts(false);
    return;
  }
  if (deckMenuOpen()) {
    if (e.key === 'Escape') { e.preventDefault(); toggleDeckMenu(false); $('[data-act=deck-menu]')?.focus(); }
    return;
  }
  if (modalOpen()) {
    if (e.key === 'Escape') { e.preventDefault(); closeModal(); }
    return;
  }
  const tag = document.activeElement?.tagName;
  const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  const key = e.key.toLowerCase();

  // Sohbet penceresi: Esc kapatır; içindeyken sayfanın kısayolları çalışmaz
  if (chat.open) {
    const inside = $('#chat-panel').contains(document.activeElement);
    if (e.key === 'Escape' && (inside || !typing)) { e.preventDefault(); closeChat(); return; }
    if (inside) return;
  }

  // Deneme sürerken kısayollar ve Esc ile çıkış yok (yazı alanından çıkmak dışında)
  if (mockBack()) {
    if (e.key === 'Escape' && typing) document.activeElement.blur();
    if (e.ctrlKey && (key === 'n' || key === 'o' || key === 's')) e.preventDefault();
    return;
  }
  if ((state.view === 'mocks' || state.view === 'mock-result') && e.key === 'Escape' && !typing) { mockNavBack(); return; }

  if (e.ctrlKey && key === 'n') { e.preventDefault(); deckForm(); return; }
  if (e.ctrlKey && key === 'o') { e.preventDefault(); guard(() => importFlow(state.view === 'home' ? null : state.deckId)); return; }

  if (String(state.view).startsWith('speaking') && e.key === 'Escape') {
    if (typing) document.activeElement.blur(); else speakingBack();
    return;
  }

  if (String(state.view).startsWith('german')) {
    if (e.key === 'Escape') { if (typing) document.activeElement.blur(); else germanBack(); return; }
    if (germanKey(e)) return;
  }

  if (String(state.view).startsWith('admin') && e.key === 'Escape') {
    if (typing) document.activeElement.blur(); else adminBack();
    return;
  }

  if ((state.view === 'fsp' || state.view === 'fsp-run') && e.key === 'Escape') {
    if (typing) document.activeElement.blur(); else fspBack();
    return;
  }

  if (state.view === 'study') {
    if (typing) return;
    const s = state.study;
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      if (!s?.res.card) { if (e.key === 'Enter') backToDeck(); return; }
      if (!s.flipped) flip(); else rate(3);
    } else if (['1', '2', '3', '4'].includes(e.key)) {
      e.preventDefault(); rate(+e.key);
    } else if (e.ctrlKey && key === 'z') {
      e.preventDefault(); undo();
    } else if (key === 'r' && !e.ctrlKey) {
      if (s?.res.card) speak(s.res.card.word, deckById(state.deckId)?.language);
    } else if (key === 'e' && !e.ctrlKey) {
      e.preventDefault(); editCurrent();
    } else if (e.key === 'Escape') {
      backToDeck();
    }
  } else if (state.view === 'essay') {
    if (e.ctrlKey && key === 's') { e.preventDefault(); state.flushEssay?.(); toast('Kaydedildi.', 'success', 1200); return; }
    if (e.key === 'Escape') {
      if (typing) document.activeElement.blur();
      else showEssays();
    }
  } else if (state.view === 'reading') {
    if (listeningKey(e, typing)) return;
    if (e.key === 'Escape') { if (typing) document.activeElement.blur(); else { flushReading(); showTestList(); } }
  } else if (state.view === 'readings' || state.view === 'listenings' || state.view === 'decks') {
    if (e.key === 'Escape' && !typing) showHome();
  } else if (state.view === 'essays' || state.view === 'phrases' || state.view === 'criteria' || state.view === 'structures') {
    if (e.key === 'Escape' && !typing) { if (state.view === 'essays') showHome(); else showEssays(); }
  } else if (state.view === 'deck') {
    if (e.ctrlKey && key === 'f') { e.preventDefault(); $('#card-search')?.focus(); $('#card-search')?.select(); return; }
    if (typing) {
      if (e.key === 'Escape') document.activeElement.blur();
      return;
    }
    if (e.key === 'Escape') { e.preventDefault(); showDecks(); }
    else if (e.key === 'Enter' && tag !== 'BUTTON') { e.preventDefault(); guard(startStudy); }
    else if (key === 'n' && !e.ctrlKey && store.canEdit(state.deckId)) {
      e.preventDefault();
      cardForm(null, state.deckId, () => { refreshDecks(); renderDeck(); });
    }
  }
});

// Sürükle-bırak ile JSON içe aktarma
let dragDepth = 0;
let innerDrag = false; // sürükleme sayfanın içinden başladıysa (görsel, metin) dosya bırakma değildir
document.addEventListener('dragstart', () => { innerDrag = true; });
document.addEventListener('dragend', () => { innerDrag = false; });
const hasFiles = (e) => !innerDrag && [...(e.dataTransfer?.types || [])].includes('Files');
document.addEventListener('dragenter', (e) => {
  if (!hasFiles(e)) return;
  dragDepth++;
  $('#drop-overlay div').textContent = state.view === 'essay' ? 'Görseli buraya bırak' : 'JSON dosyasını buraya bırak';
  document.body.classList.add('dragging');
});
document.addEventListener('dragleave', (e) => { if (hasFiles(e) && --dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
document.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
document.addEventListener('drop', async (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('dragging');
  const file = e.dataTransfer.files[0];
  if (!file) return;
  if (state.view === 'essay') {
    const img = imageFromTransfer(e.dataTransfer);
    if (img) { guard(() => attachEssayImage(state.essayId, img)); return; }
  }
  if (state.view === 'study') { toast('İçe aktarmak için önce çalışmadan çık.', 'info'); return; }
  importText(file.name, await file.text(), state.view === 'deck' ? state.deckId : null);
});

/* =========================================================== başlangıç */

async function loadProfile() {
  if (!sync.user()) { state.profileName = ''; return; }
  try { state.profileName = (await sync.getProfile())?.display_name || ''; } catch { /* çevrimdışı */ }
  renderAccount();
}

async function init() {
  initIeltsMenu();
  $$('[data-ic]').forEach((el) => { el.innerHTML = ICON[el.dataset.ic] || ''; el.setAttribute('aria-hidden', 'true'); });
  applyTheme();
  applyRail();
  await store.open();
  initFsp({ $, $$, main, state, prefs, savePrefs, store, sync, ICON, toast, guard, openModal, confirmBox, speak, stopSpeech, addWordsToDeck, openDeck,
    renderSidebar, setTitle, leaveStudy, refreshDecks, showHome });
  initSpeaking({ $, $$, main, state, prefs, savePrefs, sync, ICON, toast, openModal, confirmBox, setTitle, leaveStudy, renderSidebar, showHome });
  initGerman({ $, $$, main, state, ICON, toast, speak, setTitle, leaveStudy, renderSidebar, showHome });
  initAdmin({ $, main, state, sync, ICON, toast, openModal, confirmBox, timeAgo, fmtDur, setTitle, leaveStudy, renderSidebar, showHome });
  initListening({ store, state, main, reading, confirmBox, checkReading, renderReadingBar, showReadingPart, toast, setTitle, leaveStudy, renderSidebar, normalizeReading, readingItemHtml, openReading,
    onExamDone: onListeningDone, mockActive });
  initMock({ store, state, main, reading, confirmBox, toast, setTitle, leaveStudy, renderSidebar, showHome, normalizeReading, openReading, readingResult, flushReading, essayReportFor });
  store.onRemoteChange(onRemoteChange);
  sync.setPresenceProvider(() => (timer.status === 'running' ? Math.floor((Date.now() - liveSec() * 1000) / 1000) : null));
  sync.onStatus(() => renderAccount());
  sync.onAuth((session, event) => {
    if (event === 'PASSWORD_RECOVERY') recoveryModal();
    loadProfile();
    refreshAdmin();
    chat.unread.clear();
    resetChat();
    chat.unreadReady = false;
    refreshDecks();
    if (state.view === 'home') showHome();
    renderChatBadges();
    checkUnread();
  });
  // Önce cihazdaki verilerle hemen aç. Senkron arka planda başlar: oturumun süresi dolmuşken
  // çevrimdışıysak Supabase oturumu yenilemeyi uzun süre dener; arayüz bunu beklememeli.
  refreshDecks();
  if (!resumeMock()) showHome(); // açılışta (ve F5'te) ana sayfa; süren deneme varsa kaldığı yer
  setInterval(checkUnread, 30_000);
  addEventListener('focus', () => checkUnread());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkUnread(); });
  sync.init()
    .then(() => { refreshDecks(); renderAccount(); loadProfile(); checkUnread(); })
    .catch((e) => console.warn('Senkron başlatılamadı', e));
  // Sayaç: uygulama kapalıyken süre dolduysa şimdi bitir, çalışıyorsa saymaya devam et
  syncTimerTick();
  onTimerTick();
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { state.flushEssay?.(); flushReading(); flushFsp(); } // telefonda uygulama arka plana geçerken yazıyı kaydet
    else onTimerTick();
  });
  addEventListener('pagehide', () => state.flushEssay?.());
  if (NativeApp) {
    // Android geri tuşu: önce pencere/menü kapanır, sonra bir üst ekrana dönülür, en son uygulamadan çıkılır
    NativeApp.addListener('backButton', () => {
      if (modalOpen()) closeModal();
      else if (ieltsOpen()) toggleIelts(false);
      else if (chat.open) { if (chat.peer) closeThread(); else closeChat(); }
      else if (mockBack()) { /* deneme sürerken geri tuşu bir şey yapmaz */ }
      else if (mockNavBack()) { /* deneme sayfalarında bir üst ekran */ }
      else if (document.body.classList.contains('menu-open')) document.body.classList.remove('menu-open');
      else if (state.view === 'study') backToDeck();
      else if (state.view === 'essay' || state.view === 'phrases' || state.view === 'criteria' || state.view === 'structures') showEssays();
      else if (state.view === 'reading') { flushReading(); showTestList(); }
      else if (state.view === 'readings' || state.view === 'listenings') showHome();
      else if (state.view === 'deck') showDecks();
      else if (fspBack()) { /* FSP kendi geri adımını yaptı */ }
      else if (String(state.view).startsWith('german') && germanBack()) { /* Almanca kendi geri adımını yaptı */ }
      else if (adminBack()) { /* admin paneli kendi geri adımını yaptı */ }
      else if (['decks', 'essays'].includes(state.view)) showHome();
      else NativeApp.exitApp();
    });
    NativeApp.addListener('resume', () => { sync.schedule(0); checkForUpdate(); onTimerTick(); resetNativeVoices(); });
    setTimeout(checkForUpdate, 3000);
  }
  // Android uygulamasında dosyalar zaten pakette; önbellek işçisine gerek yok
  if (!isNative && 'serviceWorker' in navigator && location.protocol !== 'file:') {
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        // Uygulama öne geldiğinde yeni sürüm var mı diye bak
        document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
      })
      .catch((e) => console.warn('Service worker kaydedilemedi', e));
    // Yeni sürüm devreye girdi: kendiliğinden yenileme (yazı yazıyor olabilir), haber ver
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController) showReloadBanner(); });
  }
}

function showReloadBanner() {
  if ($('#update-banner')) return;
  const el = document.createElement('div');
  el.id = 'update-banner';
  el.className = 'update-banner';
  el.innerHTML = `
    <div class="ub-text"><b>Uygulama güncellendi</b> <span class="muted">· yeni sürümü görmek için yenile</span></div>
    <div class="ub-actions">
      <button class="ghost" data-ub="later">Sonra</button>
      <button class="primary" data-ub="go">Yenile</button>
    </div>`;
  el.addEventListener('click', (e) => {
    const act = e.target.closest('[data-ub]')?.dataset.ub;
    if (!act) return;
    el.remove();
    if (act === 'go') { state.flushEssay?.(); store.flush().finally(() => location.reload()); }
  });
  document.body.append(el);
}

init().catch((e) => {
  console.error(e);
  main.innerHTML = `<div class="page"><h1>Uygulama açılamadı</h1><p class="muted">${esc(e.message || e)}</p></div>`;
});
