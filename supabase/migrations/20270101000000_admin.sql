-- =====================================================================
-- Kelime: admin paneli (kullanıcı listesi, askıya alma, kişiye özel yapay zekâ sınırı)
-- Supabase SQL Editor'de bir kez çalıştırılır (tekrar çalıştırmak zarar vermez).
-- Çalışma panosu, mesajlar, yazılar, okuma ve FSP SQL'lerinden sonra çalıştırılmalı.
--
-- İlk admini eklemek için SQL Editor'de ayrıca (kendi e-postanla; bu dosyaya YAZMA):
--   insert into public.admins (user_id) select id from auth.users where email = 'SENIN-EPOSTAN' returning user_id;
--   (sonuç boşsa e-posta yanlış yazılmıştır; eklendikten sonra uygulamayı yenile)
-- Yetkiyi kaldırmak için:
--   delete from public.admins where user_id = (select id from auth.users where email = '...');
--
-- Kural: her admin_* fonksiyonu işe başlamadan admin_check() çağırır. Mesaj, yazı, okuma testi ve
-- FSP metinleri hiçbir fonksiyondan dönmez; yalnızca sayıları döner.
-- =====================================================================

-- ---------------------------------------------------------------- tablolar

-- Adminler: yalnızca SQL Editor'den değiştirilir
create table if not exists public.admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  added_at timestamptz not null default now()
);

-- Kişiye özel günlük yapay zekâ sınırı: null = genel sınır, 0 = kapalı
create table if not exists public.ai_limits (
  user_id uuid primary key references auth.users(id) on delete cascade,
  ai_daily int check (ai_daily between 0 and 100000),
  fsp_daily int check (fsp_daily between 0 and 100000),
  updated_at timestamptz not null default now()
);

-- İşlem kaydı. Kişi silinse de kayıt kalsın diye yabancı anahtar yok.
create table if not exists public.admin_log (
  id bigserial primary key,
  admin_id uuid not null,
  target_id uuid not null,
  action text not null check (action in ('suspend', 'unsuspend', 'limits')),
  detail jsonb not null default '{}',
  at timestamptz not null default now()
);
create index if not exists admin_log_target_idx on public.admin_log (target_id, id desc);

alter table public.admins enable row level security;
alter table public.ai_limits enable row level security;
alter table public.admin_log enable row level security;
-- Politika yok: tablolara doğrudan erişim kapalı, sadece aşağıdaki fonksiyonlar kullanır.
revoke all on public.admins, public.ai_limits, public.admin_log from public, anon, authenticated;
revoke all on sequence public.admin_log_id_seq from public, anon, authenticated;
-- kelime-ai ve fsp-ai kişiye özel sınırı buradan okur
grant select on public.ai_limits to service_role;

create or replace function public.admin_log_locked() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'İşlem kaydı değiştirilemez ve silinemez.' using errcode = '42501';
end $$;
revoke execute on function public.admin_log_locked() from public, anon, authenticated;
drop trigger if exists admin_log_no_change on public.admin_log;
create trigger admin_log_no_change before update or delete on public.admin_log
  for each row execute function public.admin_log_locked();
drop trigger if exists admin_log_no_truncate on public.admin_log;
create trigger admin_log_no_truncate before truncate on public.admin_log
  for each statement execute function public.admin_log_locked();

-- ---------------------------------------------------------------- yetki

-- Ben admin miyim? Parametre almaz: başkasının admin olup olmadığı sorulamaz.
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.admins a
    join auth.users u on u.id = a.user_id
    where a.user_id = auth.uid() and (u.banned_until is null or u.banned_until <= now()));
$$;

-- Admin değilse durdurur; bütün admin_* fonksiyonlarının ilk satırı.
create or replace function public.admin_check() returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if public.is_admin() is not true then
    raise exception 'Bu işlem için yetkin yok.' using errcode = '42501';
  end if;
end $$;

-- ---------------------------------------------------------------- okuma

create or replace function public.admin_users(p_days int default 28) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_days int := least(greatest(coalesce(p_days, 28), 1), 90);
  v_since timestamptz := now() - make_interval(days => v_days);
begin
  perform public.admin_check();
  return (
    with st as (
      select s.user_id, sum(s.actual_sec) as n from public.study_sessions s
      where not s.deleted and s.started_at >= extract(epoch from v_since) group by 1
    ), wd as (
      select c.user_id, count(*) as n from public.changes c
      where c.entity = 'card' and c.action = 'create' and c.at >= v_since group by 1
    ), ai as (
      select a.user_id, sum(a.words) as n from public.ai_usage a
      where a.at > now() - interval '24 hours' group by 1
    ), fs as (
      select f.user_id, sum(f.units) as n from public.fsp_usage f
      where f.at > now() - interval '24 hours' group by 1
    )
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', u.id,
      'name', coalesce(p.display_name, ''),
      'email', coalesce(u.email, ''),
      'created_at', u.created_at,
      'last_sign_in_at', u.last_sign_in_at,
      'last_seen', us.last_seen,
      'seconds', coalesce(st.n, 0),
      'words', coalesce(wd.n, 0),
      'ai_24h', coalesce(ai.n, 0),
      'fsp_24h', coalesce(fs.n, 0),
      'ai_limit', l.ai_daily,
      'fsp_limit', l.fsp_daily,
      'suspended', coalesce(u.banned_until > now(), false),
      'is_admin', ad.user_id is not null
    ) order by u.created_at desc), '[]'::jsonb)
    from auth.users u
    left join public.profiles p on p.id = u.id
    left join public.user_status us on us.user_id = u.id
    left join public.ai_limits l on l.user_id = u.id
    left join public.admins ad on ad.user_id = u.id
    left join st on st.user_id = u.id
    left join wd on wd.user_id = u.id
    left join ai on ai.user_id = u.id
    left join fs on fs.user_id = u.id);
end $$;

create or replace function public.admin_user(p_user uuid, p_days int default 28, p_tz text default 'UTC') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_days int := least(greatest(coalesce(p_days, 28), 1), 90);
  v_tz text;
  v_today date;
  v_user jsonb;
begin
  perform public.admin_check();
  v_tz := coalesce((select z.name from pg_catalog.pg_timezone_names z where z.name = p_tz limit 1), 'UTC');
  v_today := (now() at time zone v_tz)::date;

  select jsonb_build_object(
    'id', u.id,
    'name', coalesce(p.display_name, ''),
    'email', coalesce(u.email, ''),
    'created_at', u.created_at,
    'last_sign_in_at', u.last_sign_in_at,
    'last_seen', us.last_seen,
    'suspended', coalesce(u.banned_until > now(), false),
    'is_admin', exists (select 1 from public.admins a where a.user_id = u.id),
    'ai_limit', l.ai_daily,
    'fsp_limit', l.fsp_daily)
  into v_user
  from auth.users u
  left join public.profiles p on p.id = u.id
  left join public.user_status us on us.user_id = u.id
  left join public.ai_limits l on l.user_id = u.id
  where u.id = p_user;
  if v_user is null then
    raise exception 'Kullanıcı bulunamadı.' using errcode = 'P0002';
  end if;

  return v_user || jsonb_build_object(
    'usage', jsonb_build_object(
      'ai_24h', (select coalesce(sum(a.words), 0) from public.ai_usage a where a.user_id = p_user and a.at > now() - interval '24 hours'),
      'fsp_24h', (select coalesce(sum(f.units), 0) from public.fsp_usage f where f.user_id = p_user and f.at > now() - interval '24 hours'),
      'ai_30d', (select coalesce(sum(a.words), 0) from public.ai_usage a where a.user_id = p_user and a.at > now() - interval '30 days'),
      'fsp_30d', (select coalesce(sum(f.units), 0) from public.fsp_usage f where f.user_id = p_user and f.at > now() - interval '30 days')),
    'counts', jsonb_build_object(
      'reviews', (select count(*) from public.revlog r where r.user_id = p_user and not r.undone),
      'essays', (select count(*) from public.essays e where e.user_id = p_user and not e.deleted),
      'readings', (select count(*) from public.reading_tests t where t.user_id = p_user and not t.deleted),
      'fsp_attempts', (select count(*) from public.fsp_items i where i.user_id = p_user and not i.deleted and i.kind = 'attempt'),
      'messages_sent', (select count(*) from public.messages m where m.sender = p_user)),
    'decks', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'name', d.name, 'language', d.language, 'role', dm.role,
        'cards', (select count(*) from public.cards c where c.deck_id = d.id and not c.deleted),
        'members', (select count(*) from public.deck_members o where o.deck_id = d.id and not o.removed)
      ) order by d.name), '[]'::jsonb)
      from public.deck_members dm
      join public.decks d on d.id = dm.deck_id and not d.deleted
      where dm.user_id = p_user and not dm.removed),
    'days', (
      with s as (
        select (to_timestamp(x.started_at) at time zone v_tz)::date as d, sum(x.actual_sec) as n
        from public.study_sessions x
        where x.user_id = p_user and not x.deleted
          and x.started_at >= extract(epoch from now() - make_interval(days => v_days + 1))
        group by 1
      ), w as (
        select (c.at at time zone v_tz)::date as d, count(*) as n
        from public.changes c
        where c.user_id = p_user and c.entity = 'card' and c.action = 'create'
          and c.at >= now() - make_interval(days => v_days + 1)
        group by 1
      )
      select jsonb_agg(jsonb_build_object('day', g.d, 'seconds', coalesce(s.n, 0), 'words', coalesce(w.n, 0)) order by g.d)
      from (select v_today - i as d from generate_series(0, v_days - 1) i) g
      left join s on s.d = g.d
      left join w on w.d = g.d));
end $$;

create or replace function public.admin_log_list(p_user uuid default null, p_limit int default 200) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.admin_check();
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', x.id, 'at', x.at, 'action', x.action, 'detail', x.detail, 'target_id', x.target_id,
      'admin_name', coalesce(nullif(ap.display_name, ''), au.email),
      'target_name', coalesce(nullif(tp.display_name, ''), tu.email)) order by x.id desc), '[]'::jsonb)
    from (
      select * from public.admin_log l
      where p_user is null or l.target_id = p_user
      order by l.id desc
      limit least(greatest(coalesce(p_limit, 200), 1), 500)) x
    left join auth.users au on au.id = x.admin_id
    left join public.profiles ap on ap.id = x.admin_id
    left join auth.users tu on tu.id = x.target_id
    left join public.profiles tp on tp.id = x.target_id);
end $$;

-- ---------------------------------------------------------------- işlemler (hepsi kayda yazılır)

-- Askıya alma: yeni giriş ve oturum yenileme kapanır, açık oturumlar silinir.
-- Elde kalan erişim anahtarı süresi dolana kadar (varsayılan 1 saat) tablolara erişebilir.
create or replace function public.admin_suspend(p_user uuid, p_suspend boolean, p_reason text default '') returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_reason text := left(btrim(coalesce(p_reason, '')), 500);
  v_banned boolean;
begin
  perform public.admin_check();
  if p_suspend is null then raise exception 'Geçersiz istek.' using errcode = '22023'; end if;
  select coalesce(u.banned_until > now(), false) into v_banned from auth.users u where u.id = p_user for update;
  if not found then raise exception 'Kullanıcı bulunamadı.' using errcode = 'P0002'; end if;
  if p_user = auth.uid() then raise exception 'Kendi hesabını askıya alamazsın.' using errcode = '42501'; end if;
  if exists (select 1 from public.admins a where a.user_id = p_user) then
    raise exception 'Başka bir admin askıya alınamaz.' using errcode = '42501';
  end if;
  if v_banned = p_suspend then return; end if; -- zaten istenen durumda

  if p_suspend then
    update auth.users set banned_until = now() + interval '100 years' where id = p_user;
    delete from auth.sessions where user_id = p_user; -- yenileme anahtarları da birlikte silinir
  else
    update auth.users set banned_until = null where id = p_user;
  end if;
  insert into public.admin_log (admin_id, target_id, action, detail)
  values (auth.uid(), p_user, case when p_suspend then 'suspend' else 'unsuspend' end,
          case when v_reason = '' then '{}'::jsonb else jsonb_build_object('reason', v_reason) end);
end $$;

create or replace function public.admin_set_limits(p_user uuid, p_ai int default null, p_fsp int default null) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_old public.ai_limits;
begin
  perform public.admin_check();
  perform 1 from auth.users u where u.id = p_user for update;
  if not found then raise exception 'Kullanıcı bulunamadı.' using errcode = 'P0002'; end if;
  if p_ai not between 0 and 100000 or p_fsp not between 0 and 100000 then
    raise exception 'Sınır 0 ile 100000 arasında olmalı.' using errcode = '22023';
  end if;
  select * into v_old from public.ai_limits l where l.user_id = p_user;
  if v_old.ai_daily is not distinct from p_ai and v_old.fsp_daily is not distinct from p_fsp then return; end if;

  if p_ai is null and p_fsp is null then
    delete from public.ai_limits where user_id = p_user;
  else
    insert into public.ai_limits (user_id, ai_daily, fsp_daily) values (p_user, p_ai, p_fsp)
    on conflict (user_id) do update
      set ai_daily = excluded.ai_daily, fsp_daily = excluded.fsp_daily, updated_at = now();
  end if;
  insert into public.admin_log (admin_id, target_id, action, detail)
  values (auth.uid(), p_user, 'limits', jsonb_build_object(
    'ai', p_ai, 'fsp', p_fsp, 'old_ai', v_old.ai_daily, 'old_fsp', v_old.fsp_daily));
end $$;

-- ---------------------------------------------------------------- izinler
-- Supabase'in varsayılan izinleri anon'a doğrudan verilebilir; bu yüzden public yetmez, ikisi de geri alınır.

revoke execute on function public.admin_check() from public, anon, authenticated;
revoke execute on function public.is_admin(), public.admin_users(int), public.admin_user(uuid, int, text),
  public.admin_log_list(uuid, int), public.admin_suspend(uuid, boolean, text),
  public.admin_set_limits(uuid, int, int) from public, anon;
grant execute on function public.is_admin(), public.admin_users(int), public.admin_user(uuid, int, text),
  public.admin_log_list(uuid, int), public.admin_suspend(uuid, boolean, text),
  public.admin_set_limits(uuid, int, int) to authenticated;
