// @ts-check
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

// Deployment target is swappable via env vars at build time, so the same
// codebase works both on a custom domain (served from the root; TBD - not
// pointed yet) and on the GitHub Pages project URL (served from a
// /hamarpistolklubb sub-path), without touching any code. All internal
// links/assets in the site use `import.meta.env.BASE_URL` rather than
// hardcoded "/..." paths, so they pick up whichever `base` is set here.
//
// Default (no env vars set, e.g. local dev): served from "/" with the planned
// custom domain as `site` (TBD - see DEPLOYMENT.md). The live site is built by
// .github/workflows/deploy.yml for the GitHub Pages project URL:
//   SITE_URL=https://espenssk.github.io BASE_PATH=/hamarpistolklubb/ npm run build
const site = process.env.SITE_URL ?? 'https://hamarpistolklubb.no';
const base = process.env.BASE_PATH ?? '/';

// https://astro.build/config
export default defineConfig({
  site,
  base,
  compressHTML: true,
  // Two-factor moved from /mfa to the Innstillinger page; keep old links working.
  // Astro doesn't prefix redirect destinations with `base`, so add it here.
  redirects: {
    "/mfa": `${base.replace(/\/?$/, "/")}innstillinger/`,
  },
  prefetch: {
    prefetchAll: false,
    defaultStrategy: "hover",
  },
  build: {
    // Inline page CSS directly into <head> to eliminate render-blocking CSS
    // network round-trips on mobile/4G (meta CSP allows style-src 'unsafe-inline').
    inlineStylesheets: "always",
  },
  vite: {
    build: {
      // Astro inlines bundled <script>s smaller than this limit, but the meta
      // CSP in Layout.astro only allows same-origin script files, so inlined
      // scripts would be blocked. Keep JS external; other assets use Vite's
      // default limit.
      assetsInlineLimit: (filePath) => (filePath.endsWith(".js") ? false : undefined),
    },
  },
  integrations: [
    sitemap({
      // Keep these out of the sitemap too, not just robots.txt - otherwise
      // Search Console flags them as "indexed though blocked by robots.txt".
      filter: (page) =>
        !page.includes("/documents/") &&
        !page.includes("/mockups/") &&
        !page.includes("/marked") &&
        !page.includes("/forum") &&
        !page.includes("/mfa/") &&
        !page.includes("/innstillinger/") &&
        !page.replace(/\/$/, "").endsWith("/kontakt/takk") &&
        !page.replace(/\/$/, "").endsWith("/sikkerhetskurs/takk") &&
        !page.replace(/\/$/, "").endsWith("/search.json"),
    }),
  ],
});
