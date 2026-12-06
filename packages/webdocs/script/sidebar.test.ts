import { describe, expect, it } from "bun:test"
import { readdirSync } from "node:fs"
import path from "node:path"
import { sidebar } from "../sidebar.mjs"

const contentRoot = path.resolve(import.meta.dir, "../src/content/docs")
const pageExtension = /\.mdx?$/

type SidebarEntry = string | { readonly slug: string } | { readonly items: readonly SidebarEntry[] }

function contentFiles(dir: string): readonly string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return contentFiles(full)
    return pageExtension.test(entry.name) ? [full] : []
  })
}

function slugOf(file: string): string {
  const relative = path.relative(contentRoot, file).split(path.sep).join("/").replace(pageExtension, "")
  if (relative === "index") return ""
  return relative.endsWith("/index") ? relative.slice(0, -"/index".length) : relative
}

function sidebarSlugs(entries: readonly SidebarEntry[]): readonly string[] {
  return entries.flatMap((entry) => {
    if (typeof entry === "string") return [entry]
    return "slug" in entry ? [entry.slug] : sidebarSlugs(entry.items)
  })
}

describe("docs sidebar", () => {
  const pages = contentFiles(contentRoot).map(slugOf).sort()
  const listed = sidebarSlugs(sidebar)

  it("lists every content page", () => {
    expect(pages.filter((slug) => !listed.includes(slug))).toEqual([])
  })

  it("lists only pages that exist", () => {
    expect(listed.filter((slug) => !pages.includes(slug))).toEqual([])
  })

  it("lists each page once", () => {
    expect(listed.filter((slug, index) => listed.indexOf(slug) !== index)).toEqual([])
  })

  it("maps index files to their folder slug", () => {
    expect(slugOf(path.join(contentRoot, "index.mdx"))).toBe("")
    expect(slugOf(path.join(contentRoot, "tui", "index.mdx"))).toBe("tui")
    expect(slugOf(path.join(contentRoot, "tui", "keybindings.md"))).toBe("tui/keybindings")
  })
})
