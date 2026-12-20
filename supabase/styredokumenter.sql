-- Members-only board documents (årsmøteprotokoller, regnskap, saksdokumenter and
-- styremøtereferater) for /styreinfo.
--
-- The PDFs live in the private Storage bucket "styredokumenter" instead of
-- public/documents/, which anyone could download. The site asks for a short-lived
-- signed URL, which Storage only issues when the SELECT policy below allows it.
-- Only approved members and admins can read. Two-factor is enforced inside the helpers:
-- private.is_approved_member() (mfa.sql) and private.is_admin() (admin-mfa.sql) both
-- require aal2. Permissive policies are ORed, so no other storage.objects policy may
-- match this bucket; the existing ones are scoped to bucket_id = 'marked-images'.
--
-- Upload files in the dashboard (Storage → styredokumenter) using the same file name
-- as in src/pages/styreinfo.astro. The admin write policies only matter if the site
-- ever manages documents itself; the dashboard does not go through RLS.
--
-- Applied to the live project in the SQL Editor (not as a tracked migration).

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('styredokumenter', 'styredokumenter', false, 20971520, array['application/pdf'])
on conflict (id) do nothing;

-- Read: approved members (and admins). Admins need this too for upsert/move/delete.
create policy "Members read board docs" on storage.objects
  for select to authenticated
  using (bucket_id = 'styredokumenter'
         and ((select private.is_approved_member()) or (select private.is_admin())));

-- Upload new files: admins only
create policy "Admins upload board docs" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'styredokumenter' and (select private.is_admin()));

-- Replace/rename files: admins only, and the file must stay in this bucket
create policy "Admins update board docs" on storage.objects
  for update to authenticated
  using      (bucket_id = 'styredokumenter' and (select private.is_admin()))
  with check (bucket_id = 'styredokumenter' and (select private.is_admin()));

-- Delete files: admins only
create policy "Admins delete board docs" on storage.objects
  for delete to authenticated
  using (bucket_id = 'styredokumenter' and (select private.is_admin()));
