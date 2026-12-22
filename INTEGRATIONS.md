# Integrations: Supabase and Web3Forms

The site is static (GitHub Pages), so it has no server of its own. Two hosted
services do the dynamic work:

| Service | Used for | Pages |
|---|---|---|
| **Web3Forms** | Sends form submissions to the club's e-mail | `/kontakt`, `/sikkerhetskurs` |
| **Supabase** | Member accounts, database, image storage | `/marked` (Kjøp og salg), `/forum`, `/innstillinger` |

All keys in the code are **public by design**. Never put a secret key
(Supabase `service_role`/secret key, Turnstile secret) in this repository.
The repository is public.

## Web3Forms (contact and course sign-up)

- **How it works:** the form posts straight to `https://api.web3forms.com/submit`,
  and Web3Forms e-mails the content to the address that owns the access key.
  Nothing is stored on the site.
- **Code:** the access key and the shared submit logic are in
  `src/utils/web3forms.ts`. The forms are in `src/pages/kontakt.astro` and
  `src/pages/sikkerhetskurs.astro`.
- **Spam protection:** each form has hCaptcha (Web3Forms' client script) and a
  hidden `botcheck` honeypot field.
- **Without JavaScript:** the form does a normal POST, and the hidden
  `redirect` field sends the visitor to `/kontakt/takk` or `/sikkerhetskurs/takk`.
- **Changing the e-mail subject or sender name:** edit the hidden `subject` and
  `from_name` fields in the form. On `/kontakt` the subject is set per topic in
  `subjectByTopic`.
- **Changing the receiving e-mail or the key:** log in at
  [app.web3forms.com](https://app.web3forms.com) with the account that owns the
  form "Hamar Pistolklubb". Paste a new key into `WEB3FORMS_ACCESS_KEY`.

## Supabase (member area)

**Project:** `hrberuwikxvcfvzhvthg`. Manage it at
[supabase.com/dashboard](https://supabase.com/dashboard).

### Code

- **Client:** `src/utils/supabase.ts`. The URL and publishable key default to
  the live project. You can override them with `PUBLIC_SUPABASE_URL` and
  `PUBLIC_SUPABASE_PUBLISHABLE_KEY`.
- **Login, sign-up and password reset:** `src/utils/authClient.ts` (shared by
  `/marked` and `/forum`).
- **Feature logic:** `markedClient.ts`, `forumClient.ts`, `mfaClient.ts`
  (all in `src/utils/`).

### How access works

1. A visitor signs up with name, e-mail and an optional phone number. The
   trigger `on_auth_user_created` creates a row in `public.profiles` with
   `status = 'pending'`.
2. The user confirms their e-mail. Supabase sends the confirmation link.
3. An admin approves or rejects the user on `/marked` under
   **Administrasjon · Brukergodkjenning**. This sets `profiles.status`.
4. Approved members must set up two-factor authentication (TOTP) on
   `/innstillinger` before they get access to Kjøp og salg and the forum.
   Admins need it for admin actions too.

All access rules are enforced in the database with Row-Level Security (RLS),
not in the browser. They go through two helper functions:
`private.is_approved_member()` and `private.is_admin()`.

### Database, storage and functions

| What | Where | Versioned in this repo? |
|---|---|---|
| `profiles`, `listings`, `on_auth_user_created` trigger, their RLS | Live project only | No |
| Forum tables and RLS | `supabase/forum.sql` | Yes |
| Two-factor rules | `supabase/mfa.sql`, `supabase/admin-mfa.sql` | Yes |
| What happens when an account is deleted | `supabase/account-deletion.sql` | Yes |
| Listing images (bucket `marked-images`) | Supabase Storage | Policies: no |
| `upload-marked-image`: checks and stores listing photos | `supabase/functions/` | Yes |
| `cleanup-user-images`: deletes photos of deleted accounts | `supabase/functions/` | Yes |

The `.sql` files are a record of migrations that have already been applied.
Running them again is not safe. Make new changes as a new migration, and
save the SQL in `supabase/` as well.

### Dashboard settings the site depends on

- **Authentication → URL Configuration:** the Site URL and redirect URLs must
  include the live domain, or the confirmation and password-reset links won't
  work.
- **Authentication → Attack Protection:** CAPTCHA uses **Cloudflare Turnstile**.
  The public site key is in `src/utils/turnstile.ts`. The secret key is only
  in the Supabase dashboard.
- **Deleting a member:** use Authentication → Users → Delete user. Their
  profile and listings are deleted, their images are removed, and their forum
  posts are kept as «Tidligere medlem».

## If a domain or project changes

The Content Security Policy in `src/layouts/Layout.astro` lists every
external domain the site may contact (`api.web3forms.com`, `*.hcaptcha.com`,
`challenges.cloudflare.com` and the Supabase project URL). If you move to a
new Supabase project or form service, update that list too. Otherwise the
browser will block the requests.
