import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { SITEMAP_PATH, SITE_URL } from "@/data/site"
import { buildSitemapFiles, isIndexablePage, pagePath, renderRobotsTxt, renderSitemap, writeSitemapFiles } from "./sitemap"

const scratch: ScratchDir[] = []

afterEach(() => {
  scratch.splice(0).forEach(removeScratchDirSync)
})

function page(dist: string, file: string, head = ""): void {
  const target = join(dist, file)
  mkdirSync(join(target, ".."), { recursive: true })
  writeFileSync(target, ["<!doctype html><html><head>", head, "</head><body></body></html>"].join(""), "utf8")
}

function builtSite(): string {
  const dir = createScratchDirSync("website-sitemap")
  scratch.push(dir)
  page(dir.path, "index.html")
  page(dir.path, "pricing/index.html")
  page(dir.path, "privacy/index.html")
  page(dir.path, "404.html", '<meta name="robots" content="noindex">')
  page(dir.path, "hidden/index.html", '<meta name="robots" content="noindex">')
  page(dir.path, "old/index.html", '<meta http-equiv="refresh" content="0;url=/">')
  page(dir.path, "_astro/chunk/index.html")
  return dir.path
}

describe("pagePath", () => {
  it("uses directory URLs with a trailing slash, as the host serves them", () => {
    expect(pagePath("index.html")).toBe("/")
    expect(pagePath("pricing/index.html")).toBe("/pricing/")
    expect(pagePath("a/b/index.html")).toBe("/a/b/")
  })
})

describe("isIndexablePage", () => {
  it("keeps directory pages and drops error, noindex and redirect pages", () => {
    expect(isIndexablePage("pricing/index.html", "<html></html>")).toBe(true)
    expect(isIndexablePage("404.html", "<html></html>")).toBe(false)
    expect(isIndexablePage("x/index.html", '<meta name="robots" content="noindex, nofollow">')).toBe(false)
    expect(isIndexablePage("x/index.html", '<meta http-equiv="refresh" content="0;url=/">')).toBe(false)
  })
})

describe("renderSitemap", () => {
  it("writes a sitemaps.org urlset with escaped locations", () => {
    const xml = renderSitemap(["https://ellmgate.ai/", "https://ellmgate.ai/a&b/"])
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n')).toBe(true)
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">')
    expect(xml).toContain("<loc>https://ellmgate.ai/a&amp;b/</loc>")
  })
})

describe("renderRobotsTxt", () => {
  it("allows every crawler and names the sitemap", () => {
    expect(renderRobotsTxt("https://ellmgate.ai/sitemap.xml")).toBe(
      "User-agent: *\nAllow: /\n\nSitemap: https://ellmgate.ai/sitemap.xml\n",
    )
  })
})

describe("buildSitemapFiles", () => {
  it("lists only the indexable pages of the build as absolute canonical URLs", () => {
    const files = buildSitemapFiles(builtSite(), SITE_URL, SITEMAP_PATH)
    expect(files.urls).toEqual(["https://ellmgate.ai/", "https://ellmgate.ai/pricing/", "https://ellmgate.ai/privacy/"])
    expect(files.robots).toContain("Sitemap: https://ellmgate.ai/sitemap.xml")
  })

  it("fails when the build has no indexable page", () => {
    const dir = createScratchDirSync("website-sitemap-empty")
    scratch.push(dir)
    page(dir.path, "404.html", '<meta name="robots" content="noindex">')
    expect(() => buildSitemapFiles(dir.path, SITE_URL, SITEMAP_PATH)).toThrow()
  })
})

describe("writeSitemapFiles", () => {
  it("writes sitemap.xml and robots.txt into the build output", () => {
    const dist = builtSite()
    const files = writeSitemapFiles(dist, SITE_URL, SITEMAP_PATH)
    expect(readFileSync(join(dist, "sitemap.xml"), "utf8")).toBe(files.sitemap)
    expect(readFileSync(join(dist, "robots.txt"), "utf8")).toBe(files.robots)
  })
})
