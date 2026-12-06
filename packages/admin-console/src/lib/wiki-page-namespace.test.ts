import { describe, expect, it } from "bun:test"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { WIKI_PAGE_NAMESPACE, legacyWikiPageRedirectTarget, wikiPageHref } from "./wiki-page-namespace"
import { ENTERPRISE_INTELLIGENCE_NAV } from "./enterprise-intelligence-nav"

const routes = join((import.meta as ImportMeta & { dir: string }).dir, "../routes/wiki")

describe("canonical Wiki page namespace", () => {
  it("builds every page link under /wiki/page", () => {
    expect(wikiPageHref("finance")).toBe("/wiki/page/finance")
    expect(WIKI_PAGE_NAMESPACE).toBe("/wiki/page")
  })

  it("encodes slugs so they cannot escape the namespace", () => {
    expect(wikiPageHref("a/b")).toBe("/wiki/page/a%2Fb")
    expect(wikiPageHref("../graph")).toBe("/wiki/page/..%2Fgraph")
    expect(wikiPageHref("a?b=1")).toBe("/wiki/page/a%3Fb%3D1")
  })

  it("preserves the query string when redirecting a legacy link", () => {
    expect(legacyWikiPageRedirectTarget("finance", "?highlight=risk")).toBe("/wiki/page/finance?highlight=risk")
    expect(legacyWikiPageRedirectTarget("finance")).toBe("/wiki/page/finance")
  })
})

describe("route topology solves the collision structurally", () => {
  it("keeps the canonical page route under the page namespace", () => {
    expect(existsSync(join(routes, "page/[page]/+page.svelte"))).toBe(true)
    expect(existsSync(join(routes, "page/[page]/+page.server.ts"))).toBe(true)
  })

  it("keeps a legacy dynamic route that only redirects", () => {
    expect(existsSync(join(routes, "[page]/+page.server.ts"))).toBe(true)
    expect(existsSync(join(routes, "[page]/+page.svelte"))).toBe(false)
  })

  it("keeps every product route as a real static directory, which SvelteKit prefers over the dynamic one", () => {
    for (const item of ENTERPRISE_INTELLIGENCE_NAV) {
      if (item.href === "/wiki") continue
      const dir = join(routes, item.href.replace("/wiki/", ""))
      expect(`${item.href}:${existsSync(join(dir, "+page.svelte"))}`).toBe(`${item.href}:true`)
    }
  })

  it("resolves a page slug that collides with a product route, without a reserved-slug list", () => {
    expect(wikiPageHref("graph")).toBe("/wiki/page/graph")
    expect(existsSync(join(routes, "graph/+page.svelte"))).toBe(true)
    expect(wikiPageHref("graph").startsWith("/wiki/page/")).toBe(true)
  })

  for (const reserved of ["graph", "review", "audit", "policy", "settings", "overview"]) {
    it(`addresses the colliding slug ${JSON.stringify(reserved)} under the page namespace`, () => {
      expect(wikiPageHref(reserved)).toBe(`/wiki/page/${reserved}`)
    })
  }
})

describe("no ambiguous page links remain", () => {
  it("generates no /wiki/${slug} links outside the page namespace", async () => {
    const glob = new Bun.Glob("**/*.svelte")
    const root = join((import.meta as ImportMeta & { dir: string }).dir, "..")
    const offenders: string[] = []
    for await (const file of glob.scan({ cwd: root })) {
      const text = await Bun.file(join(root, file)).text()
      if (/href=\{`\/wiki\/\$\{/.test(text)) offenders.push(file)
    }
    expect(offenders).toEqual([])
  })
})
