-- =====================================================================
-- Kelime: kişiye özel yapay zekâ izinleri (admin panelinden yönetilir)
-- Supabase SQL Editor'de bir kez çalıştırılır (tekrar çalıştırmak zarar vermez).
-- FSP ve admin SQL'lerinden sonra, fsp-ai ve kelime-ai'nin yeni sürümünden ÖNCE çalıştırılmalı.
--
-- Varsayılan (satırı olmayan herkes): yapay zekâ açık, GPT değerlendirmesi kapalı,
-- Gemini değerlendirmesi açık ve 24 saatte 10 hak.
-- =====================================================================

-- ---------------------------------------------------------------- tablolar

alter table public.ai_limits
  add column if not exists ai_on boolean not null default true,       -- ana izin: kapalıysa hiçbir yapay zekâ çalışmaz
  add column if not exists gpt_on boolean not null default false,     -- FSP değerlendirmesinde GPT
  add column if not exists gpt_daily int check (gpt_daily between 0 and 100000),       -- null = 10
  add column if not exists gemini_on boolean not null default true,   -- FSP değerlendirmesinde Gemini
  add column if not exists gemini_daily int check (gemini_daily between 0 and 100000); -- null = 10

-- Değerlendirmeler ayrı sayılır: dolu satır = bir değerlendirme hakkı, null = birimle sayılan diğer FSP işleri
alter table public.fsp_usage
  add column if not exists eval text check (eval in ('gpt', 'gemini'));

alter table public.admin_log drop constraint if exists admin_log_action_check;
alter table public.admin_log add constraint admin_log_action_check
  check (action in ('suspend', 'unsuspend', 'limits', 'access'));

grant select, insert, delete on public.fsp_usage to service_role;

-- ---------------------------------------------------------------- değerlendirme hakkı (yalnızca fsp-ai çağırır)

-- Kişinin iznine ve kalan hakkına göre sağlayıcıyı seçer ve hakkı düşer. Önce GPT, olmazsa Gemini.
-- p_skip_gpt: GPT hata verdiyse ya da anahtarı yoksa yalnız Gemini'ye bakar.
-- Dönen: {provider, id} ya da {reason: 'off' | 'none' | 'limit', limit}
create or replace function public.fsp_eval_take(p_user uuid, p_skip_gpt boolean default false) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  l public.ai_limits;
  v_gpt_max int;
  v_gemini_max int;
  v_used int;
  v_id bigint;
  v_which text;
begin
  -- Aynı kişinin eşzamanlı istekleri sıraya girer; sınır aşılamaz
  perform pg_advisory_xact_lock(hashtextextended('fsp_eval:' || p_user::text, 0));
  select * into l from public.ai_limits x where x.user_id = p_user;
  if not coalesce(l.ai_on, true) or l.fsp_daily = 0 then
    return jsonb_build_object('reason', 'off');
  end if;
  v_gpt_max := case when coalesce(l.gpt_on, false) and not coalesce(p_skip_gpt, false) then coalesce(l.gpt_daily, 10) else 0 end;
  v_gemini_max := case when coalesce(l.gemini_on, true) then coalesce(l.gemini_daily, 10) else 0 end;
  if v_gpt_max + v_gemini_max = 0 then return jsonb_build_object('reason', 'none'); end if;

  foreach v_which in array array['gpt', 'gemini'] loop
    select count(*) into v_used from public.fsp_usage f
    where f.user_id = p_user and f.eval = v_which and f.at > now() - interval '24 hours';
    if v_used < (case v_which when 'gpt' then v_gpt_max else v_gemini_max end) then
      insert into public.fsp_usage (user_id, units, eval) values (p_user, 1, v_which) returning id into v_id;
      return jsonb_build_object('provider', v_which, 'id', v_id);
    end if;
  end loop;
  return jsonb_build_object('reason', 'limit', 'limit', v_gpt_max + v_gemini_max);
end $$;

-- ---------------------------------------------------------------- admin

-- İzinler ve son 24 saatin değerlendirme sayıları. p_user boşsa herkes.
create or replace function public.admin_access(p_user uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.admin_check();
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', u.id,
      'ai_on', coalesce(l.ai_on, true), 'ai', l.ai_daily, 'fsp', l.fsp_daily,
      'gpt_on', coalesce(l.gpt_on, false), 'gpt', l.gpt_daily,
      'gemini_on', coalesce(l.gemini_on, true), 'gemini', l.gemini_daily,
      'gpt_24h', coalesce(f.gpt, 0), 'gemini_24h', coalesce(f.gemini, 0), 'fsp_24h', coalesce(f.units, 0))), '[]'::jsonb)
    from auth.users u
    left join public.ai_limits l on l.user_id = u.id
    left join (
      select x.user_id, count(*) filter (where x.eval = 'gpt') as gpt, count(*) filter (where x.eval = 'gemini') as gemini,
             sum(x.units) filter (where x.eval is null) as units
      from public.fsp_usage x
      where x.at > now() - interval '24 hours' and (p_user is null or x.user_id = p_user)
      group by 1) f on f.user_id = u.id
    where p_user is null or u.id = p_user);
end $$;

-- Bütün izinleri birlikte yazar; sayı null ise varsayılan geçerlidir.
create or replace function public.admin_set_access(
  p_user uuid, p_ai_on boolean, p_ai int, p_fsp int, p_gpt_on boolean, p_gpt int, p_gemini_on boolean, p_gemini int
) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_old jsonb;
  v_new jsonb;
begin
  perform public.admin_check();
  perform 1 from auth.users u where u.id = p_user for update;
  if not found then raise exception 'Kullanıcı bulunamadı.' using errcode = 'P0002'; end if;
  if p_ai_on is null or p_gpt_on is null or p_gemini_on is null then
    raise exception 'Geçersiz istek.' using errcode = '22023';
  end if;
  if p_ai not between 0 and 100000 or p_fsp not between 0 and 100000
     or p_gpt not between 0 and 100000 or p_gemini not between 0 and 100000 then
    raise exception 'Sınır 0 ile 100000 arasında olmalı.' using errcode = '22023';
  end if;
  v_new := jsonb_build_object('ai_on', p_ai_on, 'ai', p_ai, 'fsp', p_fsp,
    'gpt_on', p_gpt_on, 'gpt', p_gpt, 'gemini_on', p_gemini_on, 'gemini', p_gemini);
  select jsonb_build_object('ai_on', coalesce(l.ai_on, true), 'ai', l.ai_daily, 'fsp', l.fsp_daily,
    'gpt_on', coalesce(l.gpt_on, false), 'gpt', l.gpt_daily, 'gemini_on', coalesce(l.gemini_on, true), 'gemini', l.gemini_daily)
  into v_old
  from (select p_user as id) x left join public.ai_limits l on l.user_id = x.id;
  if v_old = v_new then return; end if;

  insert into public.ai_limits (user_id, ai_on, ai_daily, fsp_daily, gpt_on, gpt_daily, gemini_on, gemini_daily)
  values (p_user, p_ai_on, p_ai, p_fsp, p_gpt_on, p_gpt, p_gemini_on, p_gemini)
  on conflict (user_id) do update set
    ai_on = excluded.ai_on, ai_daily = excluded.ai_daily, fsp_daily = excluded.fsp_daily,
    gpt_on = excluded.gpt_on, gpt_daily = excluded.gpt_daily,
    gemini_on = excluded.gemini_on, gemini_daily = excluded.gemini_daily, updated_at = now();
  insert into public.admin_log (admin_id, target_id, action, detail)
  values (auth.uid(), p_user, 'access', jsonb_build_object('new', v_new, 'old', v_old));
end $$;

-- Eski fonksiyon satırı silebildiği için izinleri de sıfırlardı; yerini admin_set_access aldı.
drop function if exists public.admin_set_limits(uuid, int, int);

-- ---------------------------------------------------------------- izinler

revoke execute on function public.fsp_eval_take(uuid, boolean) from public, anon, authenticated;
grant execute on function public.fsp_eval_take(uuid, boolean) to service_role;
revoke execute on function public.admin_access(uuid),
  public.admin_set_access(uuid, boolean, int, int, boolean, int, boolean, int) from public, anon;
grant execute on function public.admin_access(uuid),
  public.admin_set_access(uuid, boolean, int, int, boolean, int, boolean, int) to authenticated;
