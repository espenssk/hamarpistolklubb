-- MFA (TOTP) enforcement for the members' area.
--   * Admins must be at aal2 for every request.
--   * Members must be at aal2 only if they have a verified TOTP factor (opt-in).
-- Restrictive policies are ANDed with the existing permissive policies, so the
-- table-specific rules in forum.sql / marked setup stay unchanged.

-- ---------- Helper (private schema is not exposed via the Data API) ----------
create or replace function private.mfa_satisfied()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (select auth.jwt()->>'aal') = 'aal2'
    or (
      not (select private.is_admin())
      and not exists (
        select 1 from auth.mfa_factors f
        where f.user_id = (select auth.uid()) and f.status = 'verified'
      )
    );
$$;

revoke all on function private.mfa_satisfied() from public, anon;
grant execute on function private.mfa_satisfied() to authenticated;

-- ---------- Restrictive policies ----------
-- Members read their own profile before the MFA challenge so the client can
-- tell admins apart and redirect them. All other profile access needs aal2.
create policy "MFA required to read other profiles"
  on public.profiles as restrictive for select to authenticated
  using ((select private.mfa_satisfied()) or id = (select auth.uid()));

create policy "MFA required to change profiles"
  on public.profiles as restrictive for insert to authenticated
  with check ((select private.mfa_satisfied()));

create policy "MFA required to update profiles"
  on public.profiles as restrictive for update to authenticated
  using ((select private.mfa_satisfied()))
  with check ((select private.mfa_satisfied()));

create policy "MFA required to delete profiles"
  on public.profiles as restrictive for delete to authenticated
  using ((select private.mfa_satisfied()));

create policy "MFA required for forum threads"
  on public.forum_threads as restrictive for all to authenticated
  using ((select private.mfa_satisfied()));

create policy "MFA required for forum replies"
  on public.forum_replies as restrictive for all to authenticated
  using ((select private.mfa_satisfied()));

create policy "MFA required for listings"
  on public.listings as restrictive for all to authenticated
  using ((select private.mfa_satisfied()));

create policy "MFA required for storage objects"
  on storage.objects as restrictive for all to authenticated
  using ((select private.mfa_satisfied()));
