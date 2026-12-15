-- Medlemsforum (/forum): threads + replies for approved members.
-- Applied to the Supabase project as migration "forum_threads_and_replies".
-- Reuses public.profiles and the private.is_approved_member()/is_admin() helpers
-- that back the Kjøp og salg page; nothing existing is altered.

-- ---------- Tables ----------
create table public.forum_threads (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  author_name text not null default '',
  category text not null default 'generelt'
    check (category in ('generelt', 'arrangementer')),
  title text not null
    check (char_length(trim(title)) between 3 and 120 and title !~ '[[:cntrl:]]'),
  body text not null
    check (char_length(trim(body)) between 2 and 8000),
  event_starts_at timestamptz,
  event_location text
    check (event_location is null or (char_length(trim(event_location)) between 2 and 120 and event_location !~ '[[:cntrl:]]')),
  pinned boolean not null default false,
  locked boolean not null default false,
  reply_count integer not null default 0 check (reply_count >= 0),
  last_activity_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint forum_threads_event_fields_only_for_arrangementer
    check (category = 'arrangementer' or (event_starts_at is null and event_location is null))
);

create table public.forum_replies (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references public.forum_threads (id) on delete cascade,
  -- Optional reply-to-reply. Kept as a flat reference (not a tree) so deleting a
  -- reply never cascades away other members' answers.
  parent_id uuid references public.forum_replies (id) on delete set null,
  user_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  author_name text not null default '',
  body text not null check (char_length(trim(body)) between 1 and 4000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index forum_threads_category_activity_idx
  on public.forum_threads (category, pinned desc, last_activity_at desc);
create index forum_threads_activity_idx
  on public.forum_threads (pinned desc, last_activity_at desc);
create index forum_threads_user_created_idx on public.forum_threads (user_id, created_at);
create index forum_replies_thread_created_idx on public.forum_replies (thread_id, created_at);
create index forum_replies_user_created_idx on public.forum_replies (user_id, created_at);
create index forum_replies_parent_idx on public.forum_replies (parent_id);

-- ---------- Helpers (private schema is not exposed via the Data API) ----------
create or replace function private.under_forum_thread_quota()
returns boolean
language sql
stable
set search_path = ''
as $$
  select (
    select count(*) from public.forum_threads
    where user_id = (select auth.uid()) and created_at > now() - interval '24 hours'
  ) < 10;
$$;

create or replace function private.under_forum_reply_quota()
returns boolean
language sql
stable
set search_path = ''
as $$
  select (
    select count(*) from public.forum_replies
    where user_id = (select auth.uid()) and created_at > now() - interval '24 hours'
  ) < 100;
$$;

revoke all on function private.under_forum_thread_quota() from public, anon;
revoke all on function private.under_forum_reply_quota() from public, anon;
grant execute on function private.under_forum_thread_quota() to authenticated;
grant execute on function private.under_forum_reply_quota() to authenticated;

-- Server-controlled fields: author name snapshot, timestamps, counters.
create or replace function private.forum_threads_before_write()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    select coalesce(nullif(trim(p.full_name), ''), 'Medlem')
      into new.author_name
      from public.profiles p
      where p.id = new.user_id;
    new.author_name := coalesce(new.author_name, 'Medlem');
    new.created_at := now();
    new.updated_at := now();
    new.last_activity_at := now();
    new.reply_count := 0;
    if not (select private.is_admin()) then
      new.pinned := false;
      new.locked := false;
    end if;
  else
    new.id := old.id;
    new.user_id := old.user_id;
    new.author_name := old.author_name;
    new.created_at := old.created_at;
    -- Only the reply-counter trigger (nested, depth > 1) may move these.
    if pg_trigger_depth() = 1 then
      new.reply_count := old.reply_count;
      new.last_activity_at := old.last_activity_at;
      if (new.pinned is distinct from old.pinned or new.locked is distinct from old.locked)
         and not (select private.is_admin()) then
        raise exception 'Kun administrator kan feste eller låse tråder' using errcode = '42501';
      end if;
    end if;
    if (new.title, new.body, new.category, new.event_starts_at, new.event_location)
       is distinct from (old.title, old.body, old.category, old.event_starts_at, old.event_location) then
      new.updated_at := now();
    else
      new.updated_at := old.updated_at;
    end if;
  end if;
  return new;
end;
$$;

create or replace function private.forum_replies_before_write()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_parent_thread uuid;
begin
  if tg_op = 'INSERT' then
    select coalesce(nullif(trim(p.full_name), ''), 'Medlem')
      into new.author_name
      from public.profiles p
      where p.id = new.user_id;
    new.author_name := coalesce(new.author_name, 'Medlem');
    new.created_at := now();
    new.updated_at := now();
    if new.parent_id is not null then
      select r.thread_id into v_parent_thread from public.forum_replies r where r.id = new.parent_id;
      if v_parent_thread is distinct from new.thread_id then
        raise exception 'Svaret må tilhøre samme tråd' using errcode = '23514';
      end if;
    end if;
  else
    new.id := old.id;
    new.thread_id := old.thread_id;
    new.user_id := old.user_id;
    new.author_name := old.author_name;
    new.created_at := old.created_at;
    -- parent_id may only be cleared (by the FK "on delete set null" action).
    if new.parent_id is not null then
      new.parent_id := old.parent_id;
    end if;
    if new.body is distinct from old.body then
      new.updated_at := now();
    else
      new.updated_at := old.updated_at;
    end if;
  end if;
  return new;
end;
$$;

-- Keeps reply_count / last_activity_at in sync. SECURITY DEFINER because a
-- member replying to someone else's thread has no UPDATE rights on it.
-- Trigger functions can't be invoked via RPC, and private is not exposed.
create or replace function private.forum_replies_sync_thread()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    update public.forum_threads
      set reply_count = reply_count + 1,
          last_activity_at = greatest(last_activity_at, new.created_at)
      where id = new.thread_id;
  elsif tg_op = 'DELETE' then
    update public.forum_threads
      set reply_count = greatest(reply_count - 1, 0)
      where id = old.thread_id;
  end if;
  return null;
end;
$$;

revoke all on function private.forum_threads_before_write() from public, anon, authenticated;
revoke all on function private.forum_replies_before_write() from public, anon, authenticated;
revoke all on function private.forum_replies_sync_thread() from public, anon, authenticated;

create trigger forum_threads_before_write
  before insert or update on public.forum_threads
  for each row execute function private.forum_threads_before_write();

create trigger forum_replies_before_write
  before insert or update on public.forum_replies
  for each row execute function private.forum_replies_before_write();

create trigger forum_replies_sync_thread
  after insert or delete on public.forum_replies
  for each row execute function private.forum_replies_sync_thread();

-- ---------- Privileges (explicit, column-scoped writes) ----------
revoke all on public.forum_threads from anon, authenticated;
revoke all on public.forum_replies from anon, authenticated;

grant select, delete on public.forum_threads to authenticated;
grant insert (category, title, body, event_starts_at, event_location, pinned, locked)
  on public.forum_threads to authenticated;
grant update (category, title, body, event_starts_at, event_location, pinned, locked)
  on public.forum_threads to authenticated;

grant select, delete on public.forum_replies to authenticated;
grant insert (thread_id, parent_id, body) on public.forum_replies to authenticated;
grant update (body) on public.forum_replies to authenticated;

-- ---------- Row-Level Security ----------
alter table public.forum_threads enable row level security;
alter table public.forum_replies enable row level security;

create policy "Approved members read forum threads"
  on public.forum_threads for select
  to authenticated
  using ((select private.is_approved_member()));

create policy "Approved members create forum threads"
  on public.forum_threads for insert
  to authenticated
  with check (
    (select private.is_approved_member())
    and (select auth.uid()) = user_id
    and (select private.under_forum_thread_quota())
  );

create policy "Owners or admins update forum threads"
  on public.forum_threads for update
  to authenticated
  using (
    ((select private.is_approved_member()) and (select auth.uid()) = user_id)
    or (select private.is_admin())
  )
  with check (
    ((select private.is_approved_member()) and (select auth.uid()) = user_id)
    or (select private.is_admin())
  );

create policy "Owners or admins delete forum threads"
  on public.forum_threads for delete
  to authenticated
  using (
    ((select private.is_approved_member()) and (select auth.uid()) = user_id)
    or (select private.is_admin())
  );

create policy "Approved members read forum replies"
  on public.forum_replies for select
  to authenticated
  using ((select private.is_approved_member()));

create policy "Approved members reply to open threads"
  on public.forum_replies for insert
  to authenticated
  with check (
    (select private.is_approved_member())
    and (select auth.uid()) = user_id
    and (select private.under_forum_reply_quota())
    and exists (
      select 1 from public.forum_threads t
      where t.id = thread_id and (not t.locked or (select private.is_admin()))
    )
  );

create policy "Owners or admins update forum replies"
  on public.forum_replies for update
  to authenticated
  using (
    ((select private.is_approved_member()) and (select auth.uid()) = user_id)
    or (select private.is_admin())
  )
  with check (
    ((select private.is_approved_member()) and (select auth.uid()) = user_id)
    or (select private.is_admin())
  );

create policy "Owners or admins delete forum replies"
  on public.forum_replies for delete
  to authenticated
  using (
    ((select private.is_approved_member()) and (select auth.uid()) = user_id)
    or (select private.is_admin())
  );
