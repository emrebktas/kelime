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

/* ---- Cambridge ses klasörü (Task 3'te doldurulur) */

function renderFolder() {}

const $ = (sel, root = document) => root.querySelector(sel);
