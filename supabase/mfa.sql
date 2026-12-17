-- Two-factor authentication (TOTP, aal2) is required for all approved members.
-- Apply as migration "require_mfa_for_members" AFTER the site that sends approved
-- members to /innstillinger to set up or confirm two-factor has been deployed.
--
-- Every member rule in RLS (listings, forum, sellers' profiles and listing images in
-- storage.objects) goes through private.is_approved_member(), so this single change
-- covers all of them. Members can still read their own profile at aal1 ("Read profiles"
-- allows id = auth.uid()), which the site uses to tell pending members apart.
-- Admins already need aal2 (admin-mfa.sql). Grants are preserved by CREATE OR REPLACE.
--
-- This replaces an earlier, never-enforced draft that made two-factor opt-in for
-- members through restrictive policies; its helper private.mfa_satisfied() is dropped.

create or replace function private.is_approved_member()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select auth.jwt() ->> 'aal'), '') = 'aal2'
    and exists (
      select 1 from public.profiles
      where id = (select auth.uid()) and status = 'approved'
    );
$$;

drop function if exists private.mfa_satisfied();
