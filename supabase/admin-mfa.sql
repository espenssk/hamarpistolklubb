-- Require two-factor authentication (TOTP, aal2) for admin powers.
-- Apply as migration "require_mfa_for_admin" AFTER the /marked page with the
-- two-factor setup flow is deployed: until the admin enrolls an authenticator
-- app and signs in with it, admin-only access (user approval, moderation, reading
-- all profiles) is unavailable, while ordinary member access keeps working.
--
-- Every admin check in RLS (public.listings, public.profiles, storage.objects and
-- the forum tables) goes through private.is_admin(), so this single change covers
-- all of them. Grants are preserved by CREATE OR REPLACE.

create or replace function private.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select auth.jwt() ->> 'aal'), '') = 'aal2'
    and exists (
      select 1 from public.profiles
      where id = (select auth.uid()) and role = 'admin' and status = 'approved'
    );
$$;
