-- =====================================================================
-- Kelime: sohbeti temizle (sadece kendin için)
-- Mesajlar silinmez; temizleyen kişi o andan önceki mesajları artık görmez.
-- Karşı taraf sohbeti olduğu gibi görmeye devam eder.
-- Supabase SQL Editor'de bir kez çalıştırılır (tekrar çalıştırmak güvenli).
-- =====================================================================

create table if not exists public.chat_clears (
  user_id uuid not null references public.profiles(id) on delete cascade,
  other uuid not null references public.profiles(id) on delete cascade,
  cleared_at timestamptz not null default now(),
  primary key (user_id, other)
);
alter table public.chat_clears enable row level security;
revoke all on public.chat_clears from anon, authenticated;
-- Tabloya doğrudan erişim yok; sadece aşağıdaki fonksiyonlar kullanır.

-- Bu kullanıcının bu kişiyle sohbetini en son ne zaman temizlediği (yoksa -infinity)
create or replace function public.chat_cleared_at(p_user uuid, p_other uuid) returns timestamptz
language sql stable security definer set search_path = public as $$
  select coalesce((select c.cleared_at from chat_clears c where c.user_id = p_user and c.other = p_other),
                  '-infinity'::timestamptz);
$$;

create or replace function public.clear_chat(p_other uuid) returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Giriş yapmalısın.'; end if;
  if p_other is null or p_other = auth.uid() then raise exception 'Geçersiz kişi.'; end if;
  insert into chat_clears (user_id, other, cleared_at) values (auth.uid(), p_other, now())
  on conflict (user_id, other) do update set cleared_at = excluded.cleared_at;
  -- Temizlenen gelen mesajlar okunmuş sayılır (rozet kalmasın)
  update messages set read_at = now()
  where recipient = auth.uid() and sender = p_other and read_at is null;
end $$;

-- Kişi listesi: temizlenmiş mesajlar son mesaj/okunmamış hesabına girmez
create or replace function public.chat_contacts()
returns table (user_id uuid, display_name text, can_send boolean, last_body text,
               last_at timestamptz, last_from_me boolean, unread int)
language sql stable security definer set search_path = public as $$
  with peers as (
    select y.user_id as id
    from deck_members x
    join deck_members y on y.deck_id = x.deck_id and not y.removed and y.user_id <> x.user_id
    join decks d on d.id = x.deck_id and not d.deleted
    where x.user_id = auth.uid() and not x.removed
    union
    select case when m.sender = auth.uid() then m.recipient else m.sender end
    from messages m
    where m.sender = auth.uid() or m.recipient = auth.uid()
  )
  select p.id, p.display_name, chat_peer_ok(auth.uid(), p.id),
         left(l.body, 120), l.created_at, l.sender = auth.uid(),
         (select count(*) from messages u
           where u.sender = p.id and u.recipient = auth.uid() and u.read_at is null
             and u.created_at > chat_cleared_at(auth.uid(), p.id))::int
  from peers pr
  join profiles p on p.id = pr.id
  left join lateral (
    select m.body, m.created_at, m.sender from messages m
    where ((m.sender = p.id and m.recipient = auth.uid()) or (m.sender = auth.uid() and m.recipient = p.id))
      and m.created_at > chat_cleared_at(auth.uid(), p.id)
    order by m.created_at desc limit 1) l on true
  where auth.uid() is not null
  order by l.created_at desc nulls last, p.display_name
  limit 200;
$$;

-- Bir sohbetin mesajları: temizleme anından öncekiler gelmez
create or replace function public.chat_messages(p_other uuid, p_before timestamptz default null, p_limit int default 50)
returns table (id uuid, sender uuid, body text, created_at timestamptz, read_at timestamptz)
language sql stable security definer set search_path = public as $$
  select m.id, m.sender, m.body, m.created_at, m.read_at
  from messages m
  where auth.uid() is not null
    and ((m.sender = auth.uid() and m.recipient = p_other) or (m.sender = p_other and m.recipient = auth.uid()))
    and (p_before is null or m.created_at < p_before)
    and m.created_at > chat_cleared_at(auth.uid(), p_other)
  order by m.created_at desc
  limit least(greatest(coalesce(p_limit, 50), 1), 200);
$$;

revoke execute on function public.chat_cleared_at from anon, authenticated, public;
revoke execute on function public.clear_chat from anon, public;
grant execute on function public.clear_chat to authenticated;
