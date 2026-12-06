import { afterEach, describe, expect, it } from "bun:test"
import { createHash } from "node:crypto"
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "../testing/scratch-dir"
import {
  collectInlineSources,
  htmlFiles,
  inlineScripts,
  inlineStyles,
  renderPolicy,
  scriptAttributeViolations,
  sha256Source,
  staticSiteDirectives,
} from "./csp"

const FIXTURES = join(import.meta.dir, "../../test/fixtures/web")

const scratchDirs: ScratchDir[] = []

function scratchDir(): string {
  const dir = createScratchDirSync("web-csp")
  scratchDirs.push(dir)
  return dir.path
}

afterEach(() => {
  scratchDirs.splice(0).forEach(removeScratchDirSync)
})

describe("sha256Source", () => {
  it("produces a CSP hash source of the exact UTF-8 text", () => {
    const expected = createHash("sha256").update("alert(1)", "utf8").digest("base64")
    expect(sha256Source("alert(1)")).toBe(`'sha256-${expected}'`)
  })
})

describe("inlineScripts", () => {
  it("returns classic and module inline scripts verbatim", () => {
    const html = `<script>\n  a()\n</script><script type="module">b()</script>`
    expect(inlineScripts(html)).toEqual(["\n  a()\n", "b()"])
  })

  it("skips external scripts and data blocks", () => {
    const html =
      '<script src="/_astro/x.js"></script><script type="application/ld+json">{"a":1}</script><script type=module>c()</script>'
    expect(inlineScripts(html)).toEqual(["c()"])
  })
})

describe("inlineStyles", () => {
  it("returns style element bodies", () => {
    expect(inlineStyles('<style>a{color:red}</style><style media="print">b{}</style>')).toEqual(["a{color:red}", "b{}"])
  })
})

describe("scriptAttributeViolations", () => {
  it("flags event handler attributes and javascript URLs", () => {
    const html = `<img src="/a.png" onerror="x()"><a href="javascript:void(0)">x</a>`
    expect(scriptAttributeViolations(html)).toEqual(["onerror attribute", "javascript: URL"])
  })

  it("ignores handler-like text inside scripts and escaped markup", () => {
    const html = `<script>el.innerHTML = '<b onclick="x">'</script><code>&lt;b onclick="x"&gt;</code><div data-online="1"></div>`
    expect(scriptAttributeViolations(html)).toEqual([])
  })
})

describe("collectInlineSources", () => {
  it("hashes unique inline scripts and styles across every page", () => {
    const dist = scratchDir()
    mkdirSync(join(dist, "pricing"))
    copyFileSync(join(FIXTURES, "csp-index.html"), join(dist, "index.html"))
    copyFileSync(join(FIXTURES, "csp-pricing.html"), join(dist, "pricing", "index.html"))
    copyFileSync(join(FIXTURES, "csp-notes.txt"), join(dist, "notes.txt"))
    const inline = collectInlineSources(htmlFiles(dist))
    expect(inline.scripts).toEqual([sha256Source("a()"), sha256Source("b()")].sort())
    expect(inline.styles).toEqual([sha256Source("p{}")])
  })

  it("refuses a build that relies on inline event handlers", () => {
    const dist = scratchDir()
    writeFileSync(join(dist, "index.html"), `<button onclick="go()">Go</button>`)
    expect(() => collectInlineSources(htmlFiles(dist))).toThrow("onclick attribute")
  })
})

describe("staticSiteDirectives", () => {
  const styleHash = sha256Source("p{}")
  const policy = renderPolicy(staticSiteDirectives({ scripts: [sha256Source("a()")], styles: [styleHash] }))

  it("locks down every fetch directive by default", () => {
    expect(policy.startsWith("default-src 'none'; ")).toBe(true)
    expect(policy).toContain("object-src 'none'")
    expect(policy).toContain("base-uri 'none'")
    expect(policy).toContain("frame-ancestors 'none'")
    expect(policy).toContain("form-action 'self'")
    expect(policy.endsWith("upgrade-insecure-requests")).toBe(true)
    expect(policy).not.toContain("worker-src")
  })

  it("allows inline scripts and styles only by hash", () => {
    expect(policy).toContain(`script-src 'self' ${sha256Source("a()")};`)
    expect(policy).toContain(`style-src 'self' ${styleHash};`)
    expect(policy).toContain(`style-src-elem 'self' ${styleHash};`)
    expect(policy).not.toMatch(/script-src[^;]*'unsafe-inline'/)
    expect(policy).not.toContain("unsafe-eval")
  })

  it("allows no third-party origin", () => {
    expect(policy).not.toMatch(/https?:/)
  })

  it("places site sources after the base sources and before the hashes, in directive order", () => {
    const extended = renderPolicy(
      staticSiteDirectives(
        { scripts: [sha256Source("a()")], styles: [] },
        { "worker-src": ["'self'"], "script-src": ["'wasm-unsafe-eval'"], "img-src": ["data:"] },
      ),
    )
    expect(extended).toContain(`script-src 'self' 'wasm-unsafe-eval' ${sha256Source("a()")};`)
    expect(extended).toContain("img-src 'self' data:;")
    expect(extended).toContain("connect-src 'self'; worker-src 'self'; manifest-src 'self';")
  })

  it("rejects directives it does not know how to order", () => {
    expect(() => staticSiteDirectives({ scripts: [], styles: [] }, { "report-uri": ["/csp"] })).toThrow("report-uri")
  })
})

describe("renderPolicy", () => {
  it("rejects characters that would break the header", () => {
    expect(() => renderPolicy({ "script-src": ['"x'] })).toThrow()
    expect(() => renderPolicy({ "script-src": ["a\nb"] })).toThrow()
  })
})
