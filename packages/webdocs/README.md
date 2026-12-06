# @ellmgate-ai/webdocs

The Ellmgate documentation site, built with [Astro](https://docs.astro.build) and [Starlight](https://starlight.astro.build). It is served at `docs.ellmgate.ai`.

## Layout

| Path                     | Contents                                                                                                                         |
| :----------------------- | :------------------------------------------------------------------------------------------------------------------------------- |
| `src/content/docs/`      | The pages, one `.md` or `.mdx` file per page; the file path is the page's URL                                                    |
| `sidebar.mjs`            | The navigation. Every page must be listed exactly once (`script/sidebar.test.ts`)                                                |
| `config.mjs`             | Site URL, base path (empty), marketing site URL, contact address and social links                                                |
| `astro.config.mjs`       | Starlight setup, theme stylesheets and the config schema copy                                                                    |
| `src/styles/`            | The Ellmgate theme for Starlight (see below)                                                                                     |
| `src/components/`        | Starlight overrides (footer, header links, page title with the section trail), `Screenshot` and `ErrorPage`                      |
| `src/assets/`, `public/` | Logo marks, favicons, the social share image and `src/assets/screenshots/` (light and dark WebP pairs per app)                   |
| `src/lib/`               | Helpers for the components, with their tests                                                                                     |
| `src/pages/`             | The 404 page, built with Starlight's `StarlightPage`                                                                             |
| `script/`                | Link checker, static asset script, `security.txt` and CSP sources, brand asset list, sidebar and theme tests, config schema test |

## Theme

The site uses the same tokens as the admin console and the clients. `astro.config.mjs` loads the brand tokens from `@ellmgate-ai/ui/styles/brand` and the role tokens from `packages/ui/src/theme/roles.css`; both switch with Starlight's `data-theme` attribute, so light and dark follow the visitor's choice.

- `src/styles/palette.css` maps Starlight's `--sl-*` colour, font and shadow variables onto role tokens (`--background`, `--card`, `--primary`, `--link`, `--border`, `--success`, `--warning`, `--destructive`, `--info`). It holds no colour literals.
- `src/styles/layout.css` holds the layout rules that keep the frame still between pages (see [Navigation](#navigation)).
- `src/styles/chrome.css` styles the header, sidebar, search and footer: glass header, ring-and-tint active navigation, display-font group labels.
- `src/styles/content.css` styles page text: Space Grotesk headings, Inter body, IBM Plex Mono code, rounded tables and asides.
- `src/styles/navigation.css` styles the sidebar groups, the table of contents, the section trail above each title, the previous and next links, and thin scrollbars.
- `src/styles/components.css` styles the screenshot frame, cards and link cards, and the home page hero.

## Navigation

`sidebar.mjs` groups the pages by task: Start Here, Deploy and Operate, Admin Console (with sub-groups), Apps, Agent Concepts, Security and Licensing, and Reference. Every group except Start Here is collapsed until the visitor opens it or is on one of its pages. Enterprise pages carry an `Enterprise` badge and coming-soon pages a `Soon` badge. Each page shows its group trail above the title (`src/components/PageTitle.astro`), a table of contents for level 2 and 3 headings, and links to the previous and next page.

The frame keeps the same size and position on every page that has a sidebar; only resizing the window moves the header, sidebar, content column or table of contents:

- The page always reserves room for its scrollbar (`scrollbar-gutter: stable` on the root in `src/styles/layout.css`), so a page too short to scroll does not shift sideways.
- A page without a table of contents, such as the home page, keeps the content column at the width and position it has next to one, and the right column stays empty (`src/styles/layout.css`).
- Groups stay open between pages. `src/components/Sidebar.astro` records every open group in Starlight's sidebar state, including a group opened only because it holds the current page, so moving to another group does not collapse it. Click a group to collapse it.
- The sidebar keeps its scroll position. Starlight restores it before the web fonts load, when a label can wrap differently, so the sidebar turns off scroll anchoring and `src/components/Sidebar.astro` reapplies the position until the fonts have loaded or the visitor scrolls (`src/lib/sidebar-persist.ts`, with tests).

The 404 page (`src/pages/404.astro`) uses the splash layout without a sidebar; only their header matches the other pages.

## Screenshots

Use `src/components/Screenshot.astro` with a light and a dark image; the frame shows the one that matches the visitor's theme and opens the full-size image when clicked:

```mdx
import Screenshot from "../../../components/Screenshot.astro"
import modelsLight from "../../../assets/screenshots/admin-console/models-light.webp"
import modelsDark from "../../../assets/screenshots/admin-console/models-dark.webp"

<Screenshot light={modelsLight} dark={modelsDark} alt="The Models page with the configured models table." />
```

Where a screenshot is still to come, put `<ScreenshotPlaceholder shows="What the screenshot should show." />` (`src/components/ScreenshotPlaceholder.astro`) in its place. It shows a dashed "Screenshot to add" box in the dev server and renders nothing in a build, so `grep -rn ScreenshotPlaceholder src/content/docs` lists what is left to capture. The VS Code pages use placeholders for now.

Capture screenshots from a separate instance with fictional demo data only: example.com addresses, a made-up organisation, and no keys, tokens, fingerprints, hostnames, ports or file paths on screen. Save them as WebP, at most 1600px wide.

Change colours in `packages/ui` (the tokens live in `packages/ui/src/theme`), not here.

## Commands

Run from `packages/webdocs/`:

| Command               | Action                                                      |
| :-------------------- | :---------------------------------------------------------- |
| `bun run dev`         | Start the dev server at `localhost:4321`                    |
| `bun run build`       | Build to `./dist/`, check every internal link, add headers  |
| `bun run check:links` | Check links in an existing build                            |
| `bun run preview`     | Serve the production build locally                          |
| `bun run test`        | Run the script tests (links, sidebar, theme, config schema) |
| `bun run sync:brand`  | Copy the brand masters into `public/` and `src/assets/`     |

The engine config schema is internal and is never published with the docs (`script/config-schema.test.ts`).

## Hosting

The site is served by the Cloudflare Worker `ellmgate-docs` on `docs.ellmgate.ai`, as static assets with no Worker code. Its Worker configuration and deploy workflow are internal and are not part of the Community tree. `ellmgate.ai/docs` and everything under it redirect permanently to the same path here.

`bun run build` runs `astro build` (with Pagefind), the link check, and then `script/write-static-assets.ts`, which writes `dist/.well-known/security.txt` and `dist/_headers`. `security.txt` (RFC 9116, `script/security-txt.ts`) points `Contact` and `Policy` to the VINDCOM security disclosure policy at `https://vindcom.com/security`, the one policy for VINDCOM and Ellmgate, with `Expires` 364 days after the build, so deploy at least once a year. `_headers` holds the security headers and the Content-Security-Policy on every path, and `Cache-Control: public, max-age=31536000, immutable` on the content-hashed `/_astro/` files. Other files, including the Pagefind index, use Cloudflare's default (`public, max-age=0, must-revalidate`, revalidated with `ETag`). The generator is shared with the marketing site in `@vindcom/platform-core/web/static-assets` and fails the build if a header line would pass Cloudflare's 2,000 character limit.

### Brand, share image and footer

The favicon (`favicon.svg` and `favicon.ico`), `apple-touch-icon.png`, the 1200x630 share image `social-share.png` and the header logos in `src/assets/` are exact copies of the Ellmgate masters in `packages/admin-console/branding/`. `bun run sync:brand` copies them (the list is `script/brand-assets.ts`), and `script/brand-assets.test.ts` fails if a copy drifts. `astro.config.mjs` adds the share image to every page as an absolute `og:image` and `twitter:image` with its type, size and alt text (from `config.mjs`), and `twitter:card` `summary_large_image`. The image URL carries `?v=` with the first 12 hex characters of the image's SHA-256 (`shareImage.version` in `config.mjs`), so link previews fetch a changed image instead of a cached copy; `script/brand-assets.test.ts` fails until the version matches the file. The header logo links to the documentation home and the header's `ellmgate.ai` link leads back to the marketing site. The footer (`src/components/Footer.astro`) links VINDCOM to `https://vindcom.com` and lists ellmgate.ai, pricing, the privacy policy and terms on ellmgate.ai, the security disclosure policy and the support address. The Security Overview page has a "Reporting a Vulnerability" section that points to the same policy.

### Security headers

Every response carries the generated `Content-Security-Policy`, `Strict-Transport-Security: max-age=31536000; includeSubDomains`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, a `Permissions-Policy` that turns off camera, microphone, geolocation, payment, USB and other powerful features, `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Resource-Policy: same-origin`. This follows OWASP ASVS 5.0 V3.4.

The build hashes every inline `<script>` (classic and module) and `<style>` element in `dist` with SHA-256 and puts the hashes in the policy. It fails if a page uses an inline event handler or a `javascript:` URL. The base static-site policy is shared with the marketing site in `@vindcom/platform-core/web/csp`. The docs add only their own sources in `script/csp.ts` (`'wasm-unsafe-eval'`, `img-src data:` and `worker-src 'self'`), and `script/csp.test.ts` pins the full policy below.

```
default-src 'none'; script-src 'self' 'wasm-unsafe-eval' <script hashes>;
style-src 'self' <style hashes>; style-src-elem 'self' <style hashes>;
style-src-attr 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self';
worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none';
form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests
```

- Starlight's theme, sidebar and search scripts run by hash; there is no `'unsafe-inline'` or `'unsafe-eval'` for scripts.
- `'wasm-unsafe-eval'`, `worker-src 'self'` and `connect-src 'self'` are for Pagefind search, which loads its WebAssembly index and a worker from `/pagefind/`.
- `img-src data:` covers the inline SVG icons in Starlight's stylesheets.
- `style-src-attr 'unsafe-inline'` allows `style="…"` attributes only: Starlight and Expressive Code write them into the pages (icon sizes, select widths, hidden elements). Hashing each one would need `'unsafe-hashes'` and a much longer header. Style attributes cannot run script, and `<style>` elements stay hash-only.
- `base-uri 'none'` is the ASVS 3.4.3 minimum; the site never uses `<base>`.

### Search metadata

- Pages are `lang="en-AU"` (Starlight's single `root` locale in `astro.config.mjs`), with no `hreflang` because there is one language.
- `src/route-data.ts` is Starlight route middleware that rewrites each page's `<title>` and adds JSON-LD (`src/lib/search-metadata.ts`, with tests). The title is the page title, then the section from the sidebar trail when it fits in 60 characters (the app for pages under Apps, the top group elsewhere, none for Start Here), then `| Ellmgate Docs`, so the six Troubleshooting pages and other same-named app pages get different titles. The home page carries a `WebSite` and its publisher (`Organization`, VINDCOM) about the Ellmgate `SoftwareApplication` on ellmgate.ai; every other indexable page carries a two-step `BreadcrumbList`. The JSON-LD is a non-executable script, so the CSP does not hash it, and `noindex` pages get none. The same middleware fixes Starlight's share tags for Facebook and other link previews: `og:title` matches the full `<title>`, `og:locale` is written as `en_AU` (Open Graph wants an underscore, not the `en-AU` of the page language), and the home page is `og:type` `website` while every other page stays `article`.
- `@astrojs/sitemap` writes `sitemap-index.xml` and `sitemap-0.xml` without the 404 page or the redirect stubs, and `public/robots.txt` names the sitemap index (`script/robots.test.ts`). Cloudflare's managed robots.txt adds its AI crawler rules above it. There is no `lastmod`, and the "Last updated" date on each page is the deploy commit's date, because CI checks out one commit.
- Internal links use the trailing-slash URL the host serves. `src/lib/trailing-slash.ts` is a rehype plugin that adds the slash to root-relative page links in Markdown and to `href` on MDX components, and the link check fails the build on any internal link that would redirect to add it (`missing-trailing-slash`), as well as on missing pages and anchors.

### Routing and the 404 page

Directory URLs are canonical (`/deploy` redirects to `/deploy/`). Unknown paths return the built `404.html` with status 404. Starlight's own 404 route is turned off (`disable404Route`), so the page is `src/pages/404.astro` with `src/components/ErrorPage.astro`: a splash page with the status in the title and heading, a button to the documentation home, a pointer to search and four popular pages. It carries `<meta name="robots" content="noindex">`, is left out of Pagefind, and its copy is fixed text from `@vindcom/platform-core/web/error-pages` that never echoes the request. Request logs and Worker observability are off, so the site keeps no record of visitors; the marketing site's privacy policy describes this and Cloudflare's own handling of the traffic.
