// Admin paneli yetki testleri: yerel Supabase'e doğrudan HTTP ile gider (arayüz aradan çıkar).
// Yerel Supabase çalışmıyorsa atlanır. Çalıştırmak için:
//   KELIME_TEST_ANON=<yerel anon key> node --test tests/admin-rpc.test.mjs
// Admin ekleme ve tablo denetimi için veritabanı kabına docker ile psql çalıştırır; asla canlı projeye gitmez.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const URL_ = 'http://127.0.0.1:54321'; // bilerek sabit: yalnızca yerel
const ANON = process.env.KELIME_TEST_ANON;
const DB = process.env.KELIME_TEST_DB || 'supabase_db_kelime';
const skip = ANON ? false : 'KELIME_TEST_ANON tanımlı değil';

const sql = (q) => execFileSync('docker', ['exec', '-i', DB, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-At'],
  { input: q, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();

async function call(path, body, token = ANON, method = 'POST') {
  const res = await fetch(URL_ + path, {
    method, headers: { apikey: ANON, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* boş yanıt */ }
  return { status: res.status, data, text };
}
const rpc = (name, args, token) => call(`/rest/v1/rpc/${name}`, args, token);
const login = (u) => call('/auth/v1/token?grant_type=password', { email: u.email, password: u.password });

async function makeUser(label, meta = {}) {
  const u = { email: `t-${randomUUID()}@example.test`, password: randomUUID() };
  const r = await call('/auth/v1/signup', { email: u.email, password: u.password, data: { display_name: label, ...meta } });
  assert.equal(r.status, 200, r.text);
  return { ...u, id: r.data.user.id, token: r.data.access_token, refresh: r.data.refresh_token };
}

let admin, admin2, normal, victim;
const SECRET = `gizli-${randomUUID()}`;

before(async () => {
  if (skip) return;
  admin = await makeUser('admin');
  admin2 = await makeUser('admin2');
  normal = await makeUser('<img src=x onerror=alert(1)>', { role: 'admin', is_admin: true });
  victim = await makeUser('kurban');
  sql(`insert into public.admins (user_id) values ('${admin.id}'), ('${admin2.id}');
    insert into public.messages (sender, recipient, body) values ('${victim.id}', '${normal.id}', '${SECRET}');
    insert into public.essays (id, user_id, title, body, created_at, edited_at) values (gen_random_uuid(), '${victim.id}', '${SECRET}', '${SECRET}', 1, 1);
    insert into public.study_sessions (id, user_id, started_at, ended_at, planned_min, actual_sec)
      values (gen_random_uuid(), '${victim.id}', extract(epoch from now())::bigint - 600, extract(epoch from now())::bigint, 25, 600);
    insert into public.ai_usage (user_id, words) values ('${victim.id}', 7);`);
});
after(() => {
  if (skip || !admin) return;
  sql(`delete from auth.users where id in ('${admin.id}', '${admin2.id}', '${normal?.id ?? admin.id}', '${victim?.id ?? admin.id}');`);
});

const CALLS = () => [
  ['admin_users', {}],
  ['admin_user', { p_user: victim.id }],
  ['admin_log_list', {}],
  ['admin_suspend', { p_user: victim.id, p_suspend: true }],
  ['admin_set_limits', { p_user: victim.id, p_ai: 1, p_fsp: 1 }],
];

test('oturumsuz istek reddedilir', { skip }, async () => {
  for (const [name, args] of [...CALLS(), ['is_admin', {}], ['admin_check', {}]]) {
    const r = await rpc(name, args);
    assert.equal(r.status, 401, `${name}: ${r.text}`);
    assert.equal(r.data.code, '42501', name);
  }
});

test('normal kullanıcı reddedilir; user_metadata yetki vermez', { skip }, async () => {
  const me = await rpc('is_admin', {}, normal.token);
  assert.deepEqual([me.status, me.data], [200, false]);
  for (const [name, args] of [...CALLS(), ['admin_check', {}]]) {
    const r = await rpc(name, args, normal.token);
    assert.equal(r.status, 403, `${name}: ${r.text}`);
    assert.equal(r.data.code, '42501', name);
  }
  assert.equal(sql(`select count(*) from public.ai_limits where user_id = '${victim.id}'`), '0');
  assert.equal(sql(`select banned_until is null from auth.users where id = '${victim.id}'`), 't');
});

test('tablolara doğrudan erişim kapalı (admin dahil)', { skip }, async () => {
  for (const token of [ANON, normal.token, admin.token]) {
    for (const t of ['admins', 'ai_limits', 'admin_log']) {
      const r = await call(`/rest/v1/${t}?select=*`, undefined, token, 'GET');
      assert.ok([401, 403].includes(r.status), `${t}: ${r.status} ${r.text}`);
    }
    const w = await call('/rest/v1/admins', { user_id: normal.id }, token);
    assert.ok([401, 403].includes(w.status), w.text);
  }
});

test('admin listeyi ve kişiyi görür, özel içerik dönmez', { skip }, async () => {
  assert.equal((await rpc('is_admin', {}, admin.token)).data, true);
  const list = await rpc('admin_users', {}, admin.token);
  assert.equal(list.status, 200, list.text);
  const v = list.data.find((u) => u.id === victim.id);
  assert.equal(v.email, victim.email);
  assert.equal(v.seconds, 600);
  assert.equal(v.ai_24h, 7);
  assert.equal(v.suspended, false);
  assert.equal(list.data.find((u) => u.id === admin2.id).is_admin, true);
  const one = await rpc('admin_user', { p_user: victim.id, p_tz: 'Europe/Istanbul' }, admin.token);
  assert.equal(one.status, 200, one.text);
  assert.equal(one.data.days.length, 28);
  assert.equal(one.data.counts.messages_sent, 1);
  assert.equal(one.data.counts.essays, 1);
  assert.ok(!(list.text + one.text).includes(SECRET), 'özel içerik sızdı');
  assert.ok(!/encrypted_password|share_code|token/.test(list.text + one.text));
  const none = await rpc('admin_user', { p_user: randomUUID() }, admin.token);
  assert.ok(none.status >= 400, none.text);
});

test('sınır yazılır, 0 korunur, geçersiz değer reddedilir', { skip }, async () => {
  assert.equal((await rpc('admin_set_limits', { p_user: victim.id, p_ai: 0, p_fsp: 50 }, admin.token)).status, 204);
  const one = (await rpc('admin_user', { p_user: victim.id }, admin.token)).data;
  assert.deepEqual([one.ai_limit, one.fsp_limit], [0, 50]);
  assert.ok((await rpc('admin_set_limits', { p_user: victim.id, p_ai: -1 }, admin.token)).status >= 400);
  assert.ok((await rpc('admin_set_limits', { p_user: randomUUID(), p_ai: 1 }, admin.token)).status >= 400);
  assert.equal((await rpc('admin_set_limits', { p_user: victim.id }, admin.token)).status, 204);
  assert.equal(sql(`select count(*) from public.ai_limits where user_id = '${victim.id}'`), '0');
});

test('admin kendini ve başka admini askıya alamaz', { skip }, async () => {
  for (const id of [admin.id, admin2.id]) {
    const r = await rpc('admin_suspend', { p_user: id, p_suspend: true }, admin.token);
    assert.equal(r.status, 403, r.text);
  }
  assert.ok((await rpc('admin_suspend', { p_user: randomUUID(), p_suspend: true }, admin.token)).status >= 400);
});

test('askı: giriş, yenileme ve getUser kapanır; geri açınca giriş çalışır', { skip }, async () => {
  assert.equal((await rpc('admin_suspend', { p_user: victim.id, p_suspend: true, p_reason: 'deneme' }, admin.token)).status, 204);
  const l = await login(victim);
  assert.equal(l.status, 400, l.text);
  assert.match(l.text, /banned/i);
  const ref = await call('/auth/v1/token?grant_type=refresh_token', { refresh_token: victim.refresh });
  assert.ok(ref.status >= 400, ref.text);
  const gu = await call('/auth/v1/user', undefined, victim.token, 'GET'); // yapay zekâ fonksiyonlarının kullandığı denetim
  assert.ok(gu.status >= 400, gu.text);
  assert.equal((await rpc('admin_suspend', { p_user: victim.id, p_suspend: false }, admin.token)).status, 204);
  assert.equal((await login(victim)).status, 200);
});

test('işlemler kayda düşer ve kayıt silinemez', { skip }, async () => {
  const log = (await rpc('admin_log_list', { p_user: victim.id }, admin.token)).data;
  assert.deepEqual(log.map((x) => x.action), ['unsuspend', 'suspend', 'limits', 'limits']);
  assert.equal(log[1].detail.reason, 'deneme');
  assert.equal(log[0].admin_name, 'admin');
  for (const q of ['delete from public.admin_log', "update public.admin_log set action = 'limits'", 'truncate public.admin_log']) {
    assert.throws(() => sql(q), /değiştirilemez/);
  }
});

test('yetkisi kaldırılan admin eldeki oturumla da reddedilir', { skip }, async () => {
  sql(`delete from public.admins where user_id = '${admin2.id}'`);
  assert.equal((await rpc('is_admin', {}, admin2.token)).data, false);
  assert.equal((await rpc('admin_users', {}, admin2.token)).status, 403);
});
