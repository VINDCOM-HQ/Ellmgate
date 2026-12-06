import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"

export interface SitemapFiles {
  readonly sitemap: string
  readonly robots: string
  readonly urls: readonly string[]
}

const NOINDEX = /<meta\s+name=["']robots["']\s+content=["'][^"']*noindex/i
const REFRESH = /<meta\s+http-equiv=["']refresh["']/i
const XML_ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
}

export function isIndexablePage(relativeFile: string, html: string): boolean {
  if (path.posix.basename(relativeFile) !== "index.html") return false
  return !NOINDEX.test(html) && !REFRESH.test(html)
}

export function pagePath(relativeFile: string): string {
  const directory = path.posix.dirname(relativeFile)
  return directory === "." ? "/" : `/${directory}/`
}

function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => XML_ESCAPES[character] ?? character)
}

export function renderSitemap(urls: readonly string[]): string {
  const entries = urls.map((url) => ["  <url><loc>", escapeXml(url), "</loc></url>"].join(""))
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...entries,
    "</urlset>",
    "",
  ].join("\n")
}

export function renderRobotsTxt(sitemapUrl: string): string {
  return ["User-agent: *", "Allow: /", "", `Sitemap: ${sitemapUrl}`, ""].join("\n")
}

function htmlFiles(distDir: string, directory = ""): readonly string[] {
  return readdirSync(path.join(distDir, directory), { withFileTypes: true }).flatMap((entry) => {
    const relative = directory === "" ? entry.name : `${directory}/${entry.name}`
    if (entry.isDirectory()) return entry.name.startsWith("_") || entry.name.startsWith(".") ? [] : htmlFiles(distDir, relative)
    return entry.name.endsWith(".html") ? [relative] : []
  })
}

export function buildSitemapFiles(distDir: string, siteUrl: string, sitemapPath: string): SitemapFiles {
  const urls = htmlFiles(distDir)
    .filter((file) => isIndexablePage(file, readFileSync(path.join(distDir, file), "utf8")))
    .map((file) => new URL(pagePath(file), siteUrl).toString())
    .toSorted((left, right) => left.localeCompare(right))
  if (urls.length === 0) throw new Error(`No indexable pages found in ${distDir}`)
  return {
    sitemap: renderSitemap(urls),
    robots: renderRobotsTxt(new URL(sitemapPath, siteUrl).toString()),
    urls,
  }
}

export function writeSitemapFiles(distDir: string, siteUrl: string, sitemapPath: string): SitemapFiles {
  const files = buildSitemapFiles(distDir, siteUrl, sitemapPath)
  writeFileSync(path.join(distDir, sitemapPath.replace(/^\/+/, "")), files.sitemap, "utf8")
  writeFileSync(path.join(distDir, "robots.txt"), files.robots, "utf8")
  return files
}
