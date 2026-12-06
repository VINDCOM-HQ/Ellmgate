import { afterAll, describe, expect, it } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { createScratchDirSync, removeScratchDirSync } from "../../platform-core/src/testing/scratch-dir"
import { collectHrefs, collectIds, findBrokenLinks, pageUrl, resolveHref } from "./check-links"

const scratchDir = createScratchDirSync("webdocs-links")
const scratch = path.join(scratchDir.path, "site")
mkdirSync(scratch)

function writePage(relative: string, body: string): void {
  const file = path.join(scratch, relative)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, `<html><body>${body}</body></html>`)
}

afterAll(() => {
  removeScratchDirSync(scratchDir)
})

describe("check-links helpers", () => {
  it("collects ids and hrefs and ignores links inside scripts", () => {
    const html = '<h2 id="a&amp;b">x</h2><a href="/x#y">x</a><script>"<a href=\\"/nope\\">"</script>'
    expect([...collectIds(html)]).toEqual(["a&b"])
    expect(collectHrefs(html)).toEqual(["/x#y"])
  })

  it("maps index files to directory urls", () => {
    expect(pageUrl(scratch, path.join(scratch, "index.html"))).toBe("/")
    expect(pageUrl(scratch, path.join(scratch, "tui", "index.html"))).toBe("/tui/")
  })

  it("resolves relative and root links and skips external links", () => {
    expect(resolveHref("/tui/", "../cli#ellmgate-engine")).toEqual({ path: "/cli", hash: "ellmgate-engine" })
    expect(resolveHref("/", "https://example.com/docs/x")).toBeUndefined()
    expect(resolveHref("/", "/")).toEqual({ path: "/", hash: "" })
    expect(resolveHref("/", "mailto:a@b.c")).toBeUndefined()
  })
})

describe("findBrokenLinks", () => {
  it("reports missing pages, missing anchors and links that would redirect to add a slash", () => {
    writePage(
      "index.html",
      '<a href="/tui/#keys">ok</a><a href="/providers#x">gone</a><a href="#top">self</a><a href="/tui">redirects</a>',
    )
    writePage("tui/index.html", '<h2 id="keys">Keys</h2><a href="/#nope">bad anchor</a><a id="top"></a>')
    writePage("config.json", "{}")
    const broken = findBrokenLinks(scratch)
    expect(broken).toEqual([
      { page: "/", href: "/providers#x", reason: "missing-page" },
      { page: "/", href: "#top", reason: "missing-anchor" },
      { page: "/", href: "/tui", reason: "missing-trailing-slash" },
      { page: "/tui/", href: "/#nope", reason: "missing-anchor" },
    ])
  })
})
