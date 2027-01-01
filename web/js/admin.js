import { ic } from './icons.js';
// Admin paneli: kullanıcı listesi, kişi sayfası (özet, sınırlar, askı) ve işlem kaydı.
// Yetkiyi sunucu denetler (admin_* fonksiyonları); burada menünün gizlenmesi yetki sayılmaz.
// Gelen veri yalnızca bellekte durur; çıkışta ve hesap değişiminde silinir, cihaza yazılmaz.
// app.js bu modüle ortak yardımcıları initAdmin(ctx) ile verir.

let C = null;
const DAYS = 28;
const A = { uid: null, ok: false, users: null, user: null, detail: null, q: '', sort: 'seen', req: 0 };

const SORTS = {
  seen: ['Son görülme', (a, b) => time(b.last_seen) - time(a.last_seen)],
  created: ['Kayıt tarihi', (a, b) => time(b.created_at) - time(a.created_at)],
  seconds: ['Çalışma süresi', (a, b) => b.seconds - a.seconds],
  ai: ['Yapay zekâ kullanımı', (a, b) => (b.ai_24h + b.fsp_24h) - (a.ai_24h + a.fsp_24h)],
  name: ['Ad', (a, b) => label(a).localeCompare(label(b), 'tr')],
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const time = (d) => (d ? new Date(d).getTime() : 0);
const num = (n) => Number(n || 0).toLocaleString('tr-TR');
const label = (u) => u.name || u.email || 'Adsız kullanıcı';
const ago = (d) => (d ? C.timeAgo(d) : 'hiç');
const full = (d) => (d ? new Date(d).toLocaleString('tr-TR', { dateStyle: 'medium', timeStyle: 'short' }) : 'hiç');
const initial = (u) => esc(label(u).charAt(0).toLocaleUpperCase('tr'));

/* ------------------------------------------------------------------ başlatma ve yetki */

export function initAdmin(ctx) {
  C = ctx;
  C.main.addEventListener('click', onClick);
  C.main.addEventListener('submit', onSubmit);
  C.main.addEventListener('input', (e) => {
    if (e.target.id !== 'ad-q') return;
    A.q = e.target.value;
    renderRows();
  });
  C.main.addEventListener('change', (e) => {
    if (e.target.id !== 'ad-sort') return;
    A.sort = SORTS[e.target.value] ? e.target.value : 'seen';
    renderRows();
  });
  addEventListener('online', () => refreshAdmin());
}

const inAdmin = () => String(C?.state.view).startsWith('admin');
export const isAdmin = () => A.ok;

function forget() {
  Object.assign(A, { ok: false, users: null, user: null, detail: null, q: '', req: A.req + 1 });
  C.$('#nav-admin')?.classList.add('hidden');
  if (inAdmin()) C.showHome();
}

/** Oturum açılınca / değişince yetkiyi sunucuya sorar ve menüyü ona göre gösterir. */
export async function refreshAdmin() {
  const uid = C.sync.user()?.id || null;
  if (uid !== A.uid) { A.uid = uid; forget(); }
  if (!uid) return;
  let ok;
  try { ok = await C.sync.isAdmin(); } catch { return; } // ağ hatası: bağlantı gelince yeniden sorulur
  if (A.uid !== uid || (C.sync.user()?.id || null) !== uid) return; // bu sırada hesap değişti
  if (!ok) { forget(); return; }
  A.ok = true;
  C.$('#nav-admin')?.classList.remove('hidden');
}

/** Panel verisi ister. Ekran bu sırada değiştiyse undefined döner; yetki kalktıysa panelden çıkar. */
async function load(fn) {
  const req = ++A.req;
  try {
    const data = await fn();
    return req === A.req && inAdmin() ? data : undefined;
  } catch (e) {
    if (req !== A.req || !inAdmin()) return undefined;
    if (e.forbidden) { forget(); C.toast('Admin yetkin yok.', 'error'); return undefined; }
    C.main.innerHTML = `<div class="page ad-page">${head('Admin paneli', '')}
      <div class="panel empty">Yüklenemedi: ${esc(e.message)}<div><button data-ad="retry">Tekrar dene</button></div></div></div>`;
    return undefined;
  }
}

/* ------------------------------------------------------------------ ortak parçalar */

function setView(view) {
  C.leaveStudy();
  C.state.view = view;
  document.body.classList.remove('menu-open');
  C.renderSidebar();
  C.setTitle('Admin paneli');
  C.main.innerHTML = `<div class="page ad-page">${head('Admin paneli', '')}<div class="muted">Yükleniyor…</div></div>`;
}

const head = (title, sub, extra = '') => `
  <header class="deck-head">
    <button class="icon-btn head-btn" data-ad="back" title="Geri (Esc)" aria-label="Geri">${C.state.view === 'admin' ? C.ICON.home : C.ICON.back.replace(/width="16" height="16"[^>]*/, '')}</button>
    <div class="deck-title"><h1>${esc(title)}</h1><div class="sub">${esc(sub)}</div></div>
    ${extra}
  </header>`;

const badges = (u) => `${u.is_admin ? '<span class="badge ad-b-admin">Admin</span>' : ''}${u.suspended ? '<span class="badge ad-b-off">Askıda</span>' : ''}`;
const limitText = (n) => (n == null ? 'genel sınır' : n === 0 ? 'kapalı' : `günlük ${num(n)}`);

/* ------------------------------------------------------------------ liste */

export async function showAdmin() {
  if (!A.ok) { C.showHome(); return; }
  A.user = null;
  setView('admin');
  const users = await load(() => C.sync.adminUsers(DAYS));
  if (!users) return;
  A.users = users;
  const week = Date.now() - 7 * 86400_000;
  const tile = (name, value, sub) => `<div class="us-tile"><span class="muted">${name}</span><b>${value}</b><small>${sub}</small></div>`;
  const sum = (k) => users.reduce((a, u) => a + u[k], 0);
  C.main.innerHTML = `
    <div class="page ad-page">
      ${head('Admin paneli', 'Kullanıcılar ve kullanım', `<button data-ad="log">${ic('history')} İşlem kaydı</button>`)}
      <div class="us-tiles">
        ${tile('Kullanıcı', num(users.length), `${num(users.filter((u) => u.suspended).length)} askıda`)}
        ${tile('Son 7 günde etkin', num(users.filter((u) => time(u.last_seen) > week).length), 'uygulamayı açan kişi')}
        ${tile('Çalışma', C.fmtDur(sum('seconds')), `son ${DAYS} gün · ${num(sum('words'))} kelime eklendi`)}
        ${tile('Yapay zekâ', num(sum('ai_24h') + sum('fsp_24h')), `birim, son 24 saat · ${num(sum('fsp_24h'))} FSP`)}
      </div>
      <div class="ad-tools">
        <input type="search" id="ad-q" placeholder="Ad ya da e-posta ara" aria-label="Kullanıcı ara" autocomplete="off" value="${esc(A.q)}">
        <label>Sırala <select id="ad-sort">${Object.entries(SORTS).map(([k, [n]]) => `<option value="${k}" ${k === A.sort ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      </div>
      <div id="ad-rows" class="ad-rows"></div>
    </div>`;
  renderRows();
}

function renderRows() {
  const box = C.$('#ad-rows');
  if (!box || !A.users) return;
  const q = A.q.trim().toLocaleLowerCase('tr');
  const list = A.users
    .filter((u) => !q || `${u.name} ${u.email}`.toLocaleLowerCase('tr').includes(q))
    .sort(SORTS[A.sort][1]);
  box.innerHTML = list.map((u) => `
    <button class="ad-row ${u.suspended ? 'off' : ''}" data-ad="user" data-id="${esc(u.id)}">
      <span class="avatar">${initial(u)}</span>
      <span class="ad-who"><b>${esc(label(u))}</b><small class="muted">${esc(u.email)}</small><span class="ad-badges">${badges(u)}</span></span>
      <span class="ad-cell"><small class="muted">Son görülme</small>${esc(ago(u.last_seen))}</span>
      <span class="ad-cell"><small class="muted">Son giriş</small>${esc(ago(u.last_sign_in_at))}</span>
      <span class="ad-cell"><small class="muted">Kayıt</small>${esc(ago(u.created_at))}</span>
      <span class="ad-cell"><small class="muted">${DAYS} gün çalışma</small>${C.fmtDur(u.seconds)}</span>
      <span class="ad-cell"><small class="muted">YZ / FSP (24 sa)</small>${num(u.ai_24h)} / ${num(u.fsp_24h)}</span>
    </button>`).join('') || '<div class="panel empty">Aramaya uyan kullanıcı yok.</div>';
}

/* ------------------------------------------------------------------ kişi sayfası */

const ROLE = { owner: 'sahibi', editor: 'düzenleyebilir', viewer: 'görüntüler' };

async function showUser(id) {
  if (!A.ok) { C.showHome(); return; }
  A.user = id;
  setView('admin-user');
  const res = await load(() => Promise.all([C.sync.adminUser(id, DAYS), C.sync.adminLog(id)]));
  if (!res) return;
  const [u, log] = res;
  const days = u.days || [];
  const sum = (k) => days.reduce((a, d) => a + d[k], 0);
  const max = Math.max(...days.map((d) => d.seconds), 1);
  const level = (s) => (s < 60 ? 0 : Math.min(4, 1 + Math.floor((s / max) * 3.999)));
  const tile = (name, value, sub) => `<div class="us-tile"><span class="muted">${name}</span><b>${value}</b><small>${sub}</small></div>`;
  const count = (name, n) => `<li><span>${name}</span><b>${num(n)}</b></li>`;
  const me = u.id === A.uid;
  C.main.innerHTML = `
    <div class="page ad-page">
      ${head(label(u), u.email, `<span class="ad-badges">${badges(u)}</span>`)}
      <div class="us-tiles">
        ${tile('Son görülme', esc(ago(u.last_seen)), esc(full(u.last_seen)))}
        ${tile('Son giriş', esc(ago(u.last_sign_in_at)), esc(full(u.last_sign_in_at)))}
        ${tile('Kayıt', esc(ago(u.created_at)), esc(full(u.created_at)))}
        ${tile(`Son ${DAYS} gün`, C.fmtDur(sum('seconds')), `${num(sum('words'))} kelime eklendi`)}
      </div>
      <div class="ad-grid">
        <section class="panel">
          <h3>Çalışma <small class="muted">son ${DAYS} gün, her kare bir gün</small></h3>
          <div class="us-heat">${days.map((d) => `<span class="lv${level(d.seconds)}" title="${esc(new Date(`${d.day}T00:00:00`).toLocaleDateString('tr-TR', { weekday: 'short', day: 'numeric', month: 'short' }))}: ${C.fmtDur(d.seconds)} · ${num(d.words)} kelime"></span>`).join('')}</div>
        </section>
        <section class="panel">
          <h3>İçerik sayıları <small class="muted">metinler gösterilmez</small></h3>
          <ul class="ad-counts">
            ${count('Kart tekrarı', u.counts.reviews)}${count('Yazı', u.counts.essays)}${count('Okuma testi', u.counts.readings)}
            ${count('FSP denemesi', u.counts.fsp_attempts)}${count('Gönderilen mesaj', u.counts.messages_sent)}
          </ul>
        </section>
        <section class="panel">
          <h3>Yapay zekâ sınırı</h3>
          <p class="muted ad-note">Boş bırakırsan genel sınır geçerli olur. 0 yazarsan kapanır.</p>
          <form class="ad-limits" id="ad-limits" novalidate>
            <label>Kelime ve IELTS <input name="ai" type="number" inputmode="numeric" min="0" max="100000" step="1" placeholder="Genel sınır" value="${esc(u.ai_limit ?? '')}">
              <small class="muted">24 saatte ${num(u.usage.ai_24h)} · 30 günde ${num(u.usage.ai_30d)} birim</small></label>
            <label>FSP <input name="fsp" type="number" inputmode="numeric" min="0" max="100000" step="1" placeholder="Genel sınır" value="${esc(u.fsp_limit ?? '')}">
              <small class="muted">24 saatte ${num(u.usage.fsp_24h)} · 30 günde ${num(u.usage.fsp_30d)} birim</small></label>
            <button type="submit" class="primary">Sınırı kaydet</button>
          </form>
        </section>
        <section class="panel">
          <h3>Hesap durumu</h3>
          <p class="muted ad-note">${u.is_admin
            ? (me ? 'Bu senin hesabın; askıya alamazsın.' : 'Adminler askıya alınamaz.')
            : u.suspended
              ? 'Hesap askıda: giriş yapamaz ve yapay zekâyı kullanamaz. Verileri duruyor.'
              : 'Askıya alınan kişi giriş yapamaz, yapay zekâyı kullanamaz. Verileri silinmez.'}</p>
          ${u.is_admin ? '' : u.suspended
            ? `<button class="primary" data-ad="unsuspend">${ic('undo')} Hesabı geri aç</button>`
            : `<button class="danger-ghost" data-ad="suspend">${ic('pause')} Hesabı askıya al</button>`}
        </section>
      </div>
      <section class="panel ad-sec">
        <h3>Desteler <small class="muted">${num(u.decks.length)}</small></h3>
        ${u.decks.length ? `<ul class="ad-list">${u.decks.map((d) => `<li><b>${esc(d.name)}</b><span class="muted">${esc(String(d.language).toUpperCase())} · ${ROLE[d.role] || esc(d.role)} · ${num(d.cards)} kart · ${num(d.members)} üye</span></li>`).join('')}</ul>` : '<p class="muted">Destesi yok.</p>'}
      </section>
      <section class="panel ad-sec">
        <h3>Bu kişiyle ilgili işlemler</h3>
        ${logHtml(log, false)}
      </section>
    </div>`;
  A.detail = u;
}

async function onSubmit(ev) {
  const form = ev.target.closest('#ad-limits');
  if (!form || !inAdmin()) return;
  ev.preventDefault();
  const u = A.detail;
  const read = (el) => {
    if (el.validity.badInput) return NaN;
    const s = el.value.trim();
    return s === '' ? null : Number(s);
  };
  const ai = read(form.elements.ai), fsp = read(form.elements.fsp);
  if ([ai, fsp].some((n) => n !== null && !(Number.isInteger(n) && n >= 0 && n <= 100000))) {
    C.toast('Sınır 0 ile 100000 arasında tam sayı olmalı.', 'error');
    return;
  }
  if (ai === u.ai_limit && fsp === u.fsp_limit) { C.toast('Değişiklik yok.'); return; }
  const yes = await C.confirmBox(`${label(u)} için yeni sınır: kelime ve IELTS ${limitText(ai)}, FSP ${limitText(fsp)}.`, { title: 'Sınır değişsin mi?', ok: 'Kaydet' });
  if (yes) await act(() => C.sync.adminSetLimits(u.id, ai, fsp), 'Sınır kaydedildi.', u.id);
}

function suspendBox(u) {
  C.openModal(`
    <h2>Hesap askıya alınsın mı?</h2>
    <p class="muted">${esc(label(u))} (${esc(u.email)}) giriş yapamaz ve yapay zekâyı kullanamaz. Açık bir cihazı varsa eşitleme en geç oturum anahtarının süresi dolunca durur (varsayılan 1 saat). Verileri silinmez, hesabı sonra geri açabilirsin.</p>
    <label>Gerekçe <small>isteğe bağlı, yalnızca işlem kaydında görünür</small><input name="reason" maxlength="500" autocomplete="off"></label>
    <div class="modal-actions">
      <button type="button" data-close autofocus>Vazgeç</button>
      <button type="submit" class="danger">Askıya al</button>
    </div>`, {
    onSubmit: (f) => act(() => C.sync.adminSuspend(u.id, true, f.elements.reason.value), 'Hesap askıya alındı.', u.id),
  });
}

/** İşlemi yapar, sonucu söyler, kişi sayfasını yeniler. */
async function act(fn, done, id) {
  try { await fn(); } catch (e) {
    if (e.forbidden && !(await C.sync.isAdmin().catch(() => true))) forget();
    C.toast(e.message, 'error', 5000);
    return;
  }
  C.toast(done, 'success');
  if (C.state.view === 'admin-user' && A.user === id) await showUser(id);
}

/* ------------------------------------------------------------------ işlem kaydı */

function logText(x) {
  if (x.action === 'suspend') return `askıya aldı${x.detail.reason ? `: “${esc(x.detail.reason)}”` : ''}`;
  if (x.action === 'unsuspend') return 'hesabını geri açtı';
  return `yapay zekâ sınırını değiştirdi: kelime ve IELTS ${limitText(x.detail.ai)}, FSP ${limitText(x.detail.fsp)}`;
}
const logHtml = (log, withTarget = true) => (log.length
  ? `<ul class="ad-list">${log.map((x) => `<li><span><b>${esc(x.admin_name || 'Silinmiş admin')}</b>${withTarget ? ` → <b>${esc(x.target_name || 'silinmiş kullanıcı')}</b>` : ''}: ${logText(x)}</span><span class="muted">${esc(full(x.at))}</span></li>`).join('')}</ul>`
  : '<p class="muted">Henüz işlem yok.</p>');

async function showLog() {
  if (!A.ok) { C.showHome(); return; }
  setView('admin-log');
  const log = await load(() => C.sync.adminLog());
  if (!log) return;
  C.main.innerHTML = `<div class="page ad-page">${head('İşlem kaydı', 'Son 200 işlem · kayıtlar silinemez')}<section class="panel">${logHtml(log)}</section></div>`;
}

/* ------------------------------------------------------------------ olaylar */

function onClick(ev) {
  const el = ev.target.closest('[data-ad]');
  if (!el || !inAdmin()) return;
  switch (el.dataset.ad) {
    case 'back': adminBack(); break;
    case 'log': showLog(); break;
    case 'user': showUser(el.dataset.id); break;
    case 'retry':
      if (C.state.view === 'admin-user') showUser(A.user);
      else if (C.state.view === 'admin-log') showLog();
      else showAdmin();
      break;
    case 'suspend': suspendBox(A.detail); break;
    case 'unsuspend': {
      const u = A.detail;
      C.confirmBox(`${label(u)} yeniden giriş yapabilecek.`, { title: 'Hesap geri açılsın mı?', ok: 'Geri aç' })
        .then((yes) => yes && act(() => C.sync.adminSuspend(u.id, false), 'Hesap geri açıldı.', u.id));
      break;
    }
  }
}

/** Esc / geri: işlenirse true. */
export function adminBack() {
  const v = C?.state.view;
  if (v === 'admin-user' || v === 'admin-log') { showAdmin(); return true; }
  if (v === 'admin') { C.showHome(); return true; }
  return false;
}
