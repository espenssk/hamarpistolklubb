# Deployment (one-time setup)

This site auto-deploys to **https://espenssk.github.io/hamarpistolklubb/**
every time someone pushes to the `master` branch on GitHub - no FTP, no
manual upload. The workflow that does this lives in
`.github/workflows/deploy.yml`.

> **Custom domain: TBD.** `hamarpistolklubb.no` is **not** pointed at this
> site yet and still serves the old website. Until that is decided and done,
> the GitHub Pages project URL above is the only address for the new site.

## 1. Turn on GitHub Pages for this repository (done)

1. Go to the repository on GitHub → **Settings** → **Pages**.
2. Under "Build and deployment" → "Source", choose **GitHub Actions**.
3. That's it - the next push to `master` will build and publish the site.

## 2. Point a custom domain at GitHub Pages (TBD - not done yet)

When the club decides to move the domain (TBD), whoever has access to the
domain's DNS settings adds these records at the registrar/DNS provider
(GitHub's IPs are stable):

| Type  | Name | Value                |
|-------|------|-----------------------|
| A     | @    | 185.199.108.153       |
| A     | @    | 185.199.109.153       |
| A     | @    | 185.199.110.153       |
| A     | @    | 185.199.111.153       |
| CNAME | www  | espenssk.github.io    |

(These are GitHub Pages' standard IP addresses - see
[GitHub's docs on custom domains](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site)
if the site is later moved to a different GitHub account/org.)

Then, in the same change:

1. **Settings → Pages → Custom domain:** enter the domain and, once DNS has
   propagated (can take a few hours), tick **Enforce HTTPS**. The site is
   published with GitHub Actions, so a `CNAME` file in the repo is not used.
2. **`.github/workflows/deploy.yml`:** remove `SITE_URL` and `BASE_PATH`, and
   set the default `site` in `astro.config.mjs` to the new domain.
3. **`public/robots.txt`:** add the `Sitemap:` line for the new domain.
4. **`public/.well-known/security.txt`:** point `Contact:` at the new domain
   and add a `Canonical:` line.
5. **Supabase → Authentication → URL Configuration:** set **Site URL** to the
   new domain and add `https://<domain>/**` under **Redirect URLs**.

## Everyday content updates

Once this is set up, day-to-day maintainers do **not** need to touch any
of this - they just add/edit files in the repository (see the maintainer
guide) and push/merge to `master`. The GitHub Action handles the rest
automatically.

For the contact forms (Web3Forms) and the member area (Supabase), see
[INTEGRATIONS.md](./INTEGRATIONS.md).
