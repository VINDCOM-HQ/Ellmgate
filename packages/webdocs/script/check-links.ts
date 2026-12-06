import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"

export const SITE_BASE = ""

export type BrokenLink = {
  readonly page: string
  readonly href: string
  readonly reason: "missing-page" | "missing-anchor" | "missing-trailing-slash"
}

type Page = {
  readonly file: string
  readonly url: string
  readonly html: string
}

const SCHEME = /^[a-z][a-z0-9+.-]*:/i

export function collectIds(html: string): ReadonlySet<string> {
  const ids = [...html.matchAll(/\s(?:id|name)="([^"]*)"/g)].map((match) => decodeHtml(match[1] ?? ""))
  return new Set(ids)
}

export function collectHrefs(html: string): readonly string[] {
  const withoutCode = html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
  return [...withoutCode.matchAll(/<a\b[^>]*?\shref="([^"]*)"/gi)].map((match) => decodeHtml(match[1] ?? ""))
}

export function decodeHtml(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
}

export function pageUrl(distDir: string, file: string): string {
  const relative = path.relative(distDir, file).split(path.sep).join("/")
  const withoutIndex = relative === "index.html" ? "" : relative.replace(/(^|\/)index\.html$/, "$1")
  return `${SITE_BASE}/${withoutIndex}`
}

export function resolveHref(fromUrl: string, href: string): { path: string; hash: string } | undefined {
  if (href === "" || SCHEME.test(href) || href.startsWith("//")) return undefined
  const resolved = new URL(href, `https://docs.invalid${fromUrl}`)
  if (resolved.pathname !== SITE_BASE && !resolved.pathname.startsWith(`${SITE_BASE}/`)) return undefined
  return { path: resolved.pathname, hash: decodeURIComponent(resolved.hash.replace(/^#/, "")) }
}

export function targetFile(distDir: string, urlPath: string): string | undefined {
  const relative = decodeURIComponent(urlPath.slice(SITE_BASE.length)).replace(/^\/+/, "")
  const candidates = [
    path.join(distDir, relative, "index.html"),
    path.join(distDir, relative),
    path.join(distDir, `${relative.replace(/\/$/, "")}.html`),
  ]
  return candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile())
}

function isDirectoryPage(file: string): boolean {
  return path.basename(file) === "index.html"
}

function htmlFiles(dir: string): readonly string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === "_astro" || entry.name === "pagefind" ? [] : htmlFiles(full)
    return entry.name.endsWith(".html") ? [full] : []
  })
}

export function findBrokenLinks(distDir: string): readonly BrokenLink[] {
  const pages: readonly Page[] = htmlFiles(distDir)
    .map((file) => ({
      file,
      url: pageUrl(distDir, file),
      html: readFileSync(file, "utf8"),
    }))
    .toSorted((left, right) => left.url.localeCompare(right.url))
  const idsByFile = new Map(pages.map((page) => [page.file, collectIds(page.html)]))
  return pages.flatMap((page) =>
    collectHrefs(page.html).flatMap((href): readonly BrokenLink[] => {
      const target = resolveHref(page.url, href)
      if (target === undefined) return []
      const file = targetFile(distDir, target.path)
      if (file === undefined) return [{ page: page.url, href, reason: "missing-page" }]
      if (isDirectoryPage(file) && !target.path.endsWith("/")) return [{ page: page.url, href, reason: "missing-trailing-slash" }]
      if (target.hash === "" || !file.endsWith(".html")) return []
      const ids = idsByFile.get(file) ?? collectIds(readFileSync(file, "utf8"))
      return ids.has(target.hash) ? [] : [{ page: page.url, href, reason: "missing-anchor" }]
    }),
  )
}

function main(): void {
  const distDir = path.resolve(import.meta.dir, "..", process.argv[2] ?? "dist")
  if (!existsSync(distDir)) {
    process.stderr.write(`check-links: ${distDir} does not exist; run astro build first\n`)
    process.exit(2)
  }
  const broken = findBrokenLinks(distDir)
  broken.forEach((link) => process.stderr.write(`${link.reason}: ${link.page} -> ${link.href}\n`))
  process.stdout.write(`check-links: ${broken.length} broken or redirecting internal link(s)\n`)
  process.exit(broken.length === 0 ? 0 : 1)
}

if (import.meta.main) main()
