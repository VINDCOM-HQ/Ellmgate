# @ellmgate-ai/website

The Ellmgate marketing site, built with [Astro](https://docs.astro.build) and served as static files.

## Commands

Run from `packages/website/`:

| Command              | Action                                   |
| :------------------- | :--------------------------------------- |
| `bun run dev`        | Start the dev server at `localhost:4400` |
| `bun run build`      | Build the static site to `./dist/`       |
| `bun run preview`    | Serve the production build locally       |
| `bun run typecheck`  | `astro check` and `tsc`                  |
| `bun run test`       | Run the unit tests under `src/`          |
| `bun run sync:brand` | Copy the brand masters into `public/`    |

The site imports two workspace packages: `@ellmgate-ai/ui` (brand, role and role-colour stylesheets, and the `tron-grid` primitive) and `@vindcom/platform-core` (pricing data, licence and provider schemas). The GitHub star count is fetched by `src/data/repo-stats.ts` while `astro build` runs, so the browser never calls GitHub.

## Hosting

The site is served by the Cloudflare Worker `ellmgate-website` on `ellmgate.ai`, as static assets with no Worker code. Its Worker configuration and deploy workflow are internal and are not part of the Community tree.

`bun run build` runs `astro build` and then `scripts/write-static-assets.ts`, which writes these files into `dist`:

- `_headers`: the security headers and the Content-Security-Policy on every path, and `Cache-Control: public, max-age=31536000, immutable` on the content-hashed `/_astro/` files. Other files use Cloudflare's default (`public, max-age=0, must-revalidate`, revalidated with `ETag`).
- `_redirects`: `/docs` and `/docs/*` move permanently (301) to the same path on `docs.ellmgate.ai`.
- `.well-known/security.txt` (RFC 9116, `src/lib/security-txt.ts`): `Contact` and `Policy` point to the VINDCOM security disclosure policy at `https://vindcom.com/security`, the one policy for VINDCOM and Ellmgate, with `Expires` 364 days after the build, `Preferred-Languages: en` and `Canonical: https://ellmgate.ai/.well-known/security.txt`. Deploy at least once a year so it does not expire.
- `sitemap.xml` and `robots.txt` (`src/lib/sitemap.ts`): the sitemap lists every built `index.html` that has no `noindex` and is not a redirect stub, as its absolute trailing-slash URL (so the 404 page is left out), and `robots.txt` allows every crawler and names the sitemap. The build fails if no page is indexable. Cloudflare's managed robots.txt adds its AI crawler rules above this file on `ellmgate.ai`. There is no `lastmod`: the CI checkout is shallow, so file dates would not be reliable.

The generator is shared with the documentation site in `@vindcom/platform-core/web/static-assets` (`packages/platform-core/src/web/static-assets.ts`, with its tests). It fails the build if a header line would pass Cloudflare's 2,000 character limit.

### Security headers

| Header                         | Value                                                                         |
| :----------------------------- | :---------------------------------------------------------------------------- |
| `Content-Security-Policy`      | Generated at build time (below)                                               |
| `Strict-Transport-Security`    | `max-age=31536000; includeSubDomains`                                         |
| `X-Content-Type-Options`       | `nosniff`                                                                     |
| `X-Frame-Options`              | `DENY` (legacy browsers; `frame-ancestors 'none'` is the control)             |
| `Referrer-Policy`              | `strict-origin-when-cross-origin`                                             |
| `Permissions-Policy`           | Camera, microphone, geolocation, payment, USB and other powerful features off |
| `Cross-Origin-Opener-Policy`   | `same-origin`                                                                 |
| `Cross-Origin-Resource-Policy` | `same-origin`                                                                 |

The policy follows OWASP ASVS 5.0 V3.4 (3.4.1 HSTS, 3.4.3 CSP, 3.4.4 nosniff, 3.4.5 referrer policy, 3.4.6 `frame-ancestors`, 3.4.8 COOP).

### Content-Security-Policy

The build hashes each inline `<script>` (classic and module) and `<style>` element in `dist` with SHA-256 and puts the hashes in the policy. It fails if a page uses an inline event handler (`onclick=` and similar) or a `javascript:` URL, because the policy would block them. The base static-site policy is shared with the documentation site in `@vindcom/platform-core/web/csp`. The website adds no sources of its own: `src/lib/csp.ts` is an empty set of extra sources, and `src/lib/csp.test.ts` pins the full policy below.

```
default-src 'none'; script-src 'self' <script hashes>; style-src 'self' <style hashes>;
style-src-elem 'self' <style hashes>; style-src-attr 'unsafe-inline'; img-src 'self';
font-src 'self'; connect-src 'self'; manifest-src 'self'; object-src 'none';
base-uri 'none'; form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests
```

- Scripts run only from the site's own origin or by hash. There is no `'unsafe-inline'` or `'unsafe-eval'` for scripts.
- `style-src-attr 'unsafe-inline'` allows `style="…"` attributes only. The built pages use them for layout values (bar heights, demo sizes). Hashing each one would need `'unsafe-hashes'` and a much longer header, and would break as soon as script sets a new value. Style attributes cannot run script, and `<style>` elements stay hash-only.
- `base-uri 'none'` is stricter than `'self'` and is the ASVS 3.4.3 minimum; the site never uses `<base>`.
- The site loads nothing from another origin, so no third-party source is listed.

### Brand assets

The favicon (`favicon.svg` and `favicon.ico`), the 180x180 `apple-touch-icon.png`, the 1200x630 share image `og-image.png` and the logos in `public/brand/` and `public/console/` are exact copies of the Ellmgate masters in `packages/admin-console/branding/`. `bun run sync:brand` copies them (the list is `src/data/brand.ts`), and `src/data/brand.test.ts` fails if a copy drifts from its master. `BaseLayout.astro` sends the share image on every page as an absolute `og:image` and `twitter:image` with its type, size and alt text, and `twitter:card` `summary_large_image`. The image URL carries `?v=` with the first 12 hex characters of the image's SHA-256 (`SHARE_IMAGE.version` in `src/data/brand.ts`), so Discord, Slack, LinkedIn and others fetch a changed image instead of their cached copy; `src/data/brand.test.ts` fails until the version matches the file, so update it whenever the image changes.

The header and footer logos link to the home page. The footer's "A product of VINDCOM" mark and the VINDCOM name in the copyright line link to `https://vindcom.com` (`VINDCOM_URL` in `src/data/nav-items.ts`), and "Report a security issue" opens the VINDCOM security disclosure policy.

### Routing and the 404 page

- Directory URLs are canonical: `/pricing` redirects to `/pricing/` (`html_handling: "auto-trailing-slash"`). Internal links, canonical URLs and the sitemap always use the trailing-slash form so no link costs a redirect (`src/data/nav-items.test.ts`).
- Unknown paths return the built `404.html` with status 404 (`not_found_handling: "404-page"`). It uses `src/components/ErrorPage.astro`: the site layout around a centred `.card` with the status, one sentence, a button back to the home page and links to Documentation, Pricing and Contact. It carries `<meta name="robots" content="noindex">`, and its copy is fixed text from `@vindcom/platform-core/web/error-pages` that never echoes the request.
- Request logs and Worker observability are off, so the site keeps no record of visitors. The privacy policy (`/privacy`) describes this and Cloudflare's own handling of the traffic; change both together.

### Search metadata

`BaseLayout.astro` sends one `<title>`, a meta description, a canonical URL (not on `noindex` pages), `lang="en-AU"` and the share tags on every page. The default title and description are in `src/data/site.ts`; other pages pass their own. Structured data (`src/lib/structured-data.ts`) is JSON-LD in a non-executable `<script type="application/ld+json">`, so the CSP does not hash it: the home page carries one graph with VINDCOM as the publisher (`Organization`), the `WebSite` and Ellmgate as a `SoftwareApplication` with the free Community Edition offer, and the pricing page carries an `FAQPage` built from the same `ELLMGATE_PRICING_FAQ` the page shows. It names no people and claims no ratings, reviews or Enterprise prices; `src/lib/structured-data.test.ts` checks this. The layout preloads the two fonts the first screen needs (Inter latin and Space Grotesk latin 600, both `font-display: swap`), and the header and footer logos carry `width` and `height` so they reserve their space before they load.

### Legal pages

`/privacy` and `/terms` (`src/pages/`, laid out by `src/components/LegalPage.astro`, with the version, date and shared details in `src/data/legal.ts`) cover ellmgate.ai, docs.ellmgate.ai and the licence activation service. They are written to match the privacy policy and terms on vindcom.com, which cover the VINDCOM contact form that the Contact and Request a demo links open. Change both sites together and bump the version and date on each.
