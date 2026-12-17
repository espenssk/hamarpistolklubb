-- What happens to a member's data when their account is deleted
-- (Supabase dashboard → Authentication → Users → Delete user, or the Admin API).
--
-- * profiles and listings: deleted, via the existing ON DELETE CASCADE from auth.users.
-- * Forum threads and replies: kept, but shown as «Tidligere medlem», so other members'
--   replies in threads the user started are not lost.
-- * Listing images in Storage: deleted by the Edge Function cleanup-user-images
--   (supabase/functions/cleanup-user-images), which a trigger calls through pg_net.
--   Storage files can't be deleted with SQL.
--
-- Applied as migration "account_deletion_cleanup", after forum.sql. Deploy the Edge
-- Function first (with verify_jwt off: it only acts on users that no longer exist).

-- pg_net lives in the extensions schema (its functions are in the "net" schema).
create extension if not exists pg_net with schema extensions;

-- ---------- Forum posts survive account deletion, anonymised ----------
alter table public.forum_threads alter column user_id drop not null;
alter table public.forum_replies alter column user_id drop not null;

alter table public.forum_threads
  drop constraint forum_threads_user_id_fkey,
  add constraint forum_threads_user_id_fkey
    foreign key (user_id) references public.profiles (id) on delete set null;

alter table public.forum_replies
  drop constraint forum_replies_user_id_fkey,
  add constraint forum_replies_user_id_fkey
    foreign key (user_id) references public.profiles (id) on delete set null;

-- Same as forum.sql, except that the FK action may clear user_id and the name is then
-- replaced. Members can't do this themselves: they have no UPDATE grant on user_id.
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
    if new.user_id is null and old.user_id is not null then
      -- The author's account was deleted ("on delete set null").
      new.author_name := 'Tidligere medlem';
    else
      new.user_id := old.user_id;
      new.author_name := old.author_name;
    end if;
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
    if new.user_id is null and old.user_id is not null then
      -- The author's account was deleted ("on delete set null").
      new.author_name := 'Tidligere medlem';
    else
      new.user_id := old.user_id;
      new.author_name := old.author_name;
    end if;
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

-- ---------- Listing images are deleted with the account ----------
-- pg_net sends the request only after the transaction commits, so nothing is deleted
-- if the account deletion is rolled back.
create or replace function private.cleanup_user_images()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from storage.objects
    where bucket_id = 'marked-images' and name like old.id::text || '/%'
  ) then
    perform net.http_post(
      url := 'https://hrberuwikxvcfvzhvthg.supabase.co/functions/v1/cleanup-user-images',
      body := jsonb_build_object('user_id', old.id),
      timeout_milliseconds := 10000
    );
  end if;
  return old;
end;
$$;

revoke all on function private.cleanup_user_images() from public, anon, authenticated;

drop trigger if exists profiles_cleanup_images on public.profiles;
create trigger profiles_cleanup_images
  after delete on public.profiles
  for each row execute function private.cleanup_user_images();
