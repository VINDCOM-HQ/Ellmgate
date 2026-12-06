import { afterEach, describe, expect, it, spyOn } from "bun:test"
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "../testing/scratch-dir"
import { sha256Source } from "./csp"
import {
  HEADER_LINE_LIMIT,
  NOTICES_PATH,
  STATIC_SITE_SECURITY_HEADERS,
  headersFile,
  redirectsFile,
  runStaticAssetsCommand,
  writeStaticAssets,
} from "./static-assets"

const PAGE_WITH_INLINE_SCRIPT = join(import.meta.dir, "../../test/fixtures/web/inline-script.html")
const PAGE_WITH_INLINE_STYLE = "<style>p{}</style>"

const scratchDirs: ScratchDir[] = []

function scratchDir(): string {
  const dir = createScratchDirSync("web-static-assets")
  scratchDirs.push(dir)
  return dir.path
}

afterEach(() => {
  scratchDirs.splice(0).forEach(removeScratchDirSync)
})

describe("headersFile", () => {
  it("sends the security headers and the policy on every path, and caches hashed assets for a year", () => {
    const file = headersFile("default-src 'none'")
    const lines = file.split("\n")
    expect(lines[0]).toBe("/*")
    for (const [name, value] of STATIC_SITE_SECURITY_HEADERS) expect(lines).toContain(`  ${name}: ${value}`)
    expect(lines).toContain("  Content-Security-Policy: default-src 'none'")
    expect(file).toContain("/_astro/*\n  Cache-Control: public, max-age=31536000, immutable\n")
  })

  it("refuses a policy longer than a header line may be", () => {
    expect(() => headersFile(`default-src ${"a".repeat(HEADER_LINE_LIMIT)}`)).toThrow("2000")
  })
})

describe("redirectsFile", () => {
  it("writes one rule per line and refuses an unsafe rule", () => {
    expect(redirectsFile(["/a https://b.example/ 301", "/a/* https://b.example/:splat 301"])).toBe(
      "/a https://b.example/ 301\n/a/* https://b.example/:splat 301\n",
    )
    expect(() => redirectsFile(["/a\n/b 301"])).toThrow()
  })
})

describe("writeStaticAssets", () => {
  it("writes _headers with the build's hashes and _redirects", () => {
    const dist = scratchDir()
    copyFileSync(PAGE_WITH_INLINE_SCRIPT, join(dist, "index.html"))
    const summary = writeStaticAssets(dist, {
      cspSources: { "img-src": ["data:"] },
      redirects: ["/old https://new.example/ 301"],
    })
    expect(summary).toEqual({ pages: 1, scripts: 1, styles: 0, redirects: 1 })
    const headers = readFileSync(join(dist, "_headers"), "utf8")
    expect(headers).toContain(`Content-Security-Policy: default-src 'none'; script-src 'self' ${sha256Source("a()")};`)
    expect(headers).toContain("img-src 'self' data:;")
    expect(readFileSync(join(dist, "_redirects"), "utf8")).toBe("/old https://new.example/ 301\n")
  })

  it("publishes the site's third-party notices", () => {
    const dist = scratchDir()
    writeFileSync(join(dist, "index.html"), "<p>x</p>")
    const notices = join(scratchDir(), "THIRD_PARTY_NOTICES.txt")
    writeFileSync(notices, "astro MIT\n")
    writeStaticAssets(dist, { notices })
    expect(readFileSync(join(dist, NOTICES_PATH), "utf8")).toBe("astro MIT\n")
  })

  it("writes no _redirects when there are none", () => {
    const dist = scratchDir()
    writeFileSync(join(dist, "index.html"), "<p>x</p>")
    writeStaticAssets(dist, {})
    expect(existsSync(join(dist, "_headers"))).toBe(true)
    expect(existsSync(join(dist, "_redirects"))).toBe(false)
  })

  it("refuses an empty build", () => {
    expect(() => writeStaticAssets(scratchDir(), {})).toThrow("No HTML files")
  })
})

describe("runStaticAssetsCommand", () => {
  it("reports usage and fails without a build directory", () => {
    const stderr = spyOn(process.stderr, "write").mockImplementation(() => true)
    try {
      expect(runStaticAssetsCommand([], {})).toBe(1)
      expect(String(stderr.mock.calls[0]?.[0])).toContain("Usage:")
    } finally {
      stderr.mockRestore()
    }
  })

  it("writes the files and reports a summary", () => {
    const dist = scratchDir()
    writeFileSync(join(dist, "index.html"), PAGE_WITH_INLINE_STYLE)
    const stdout = spyOn(process.stdout, "write").mockImplementation(() => true)
    try {
      expect(runStaticAssetsCommand([dist], {})).toBe(0)
      expect(String(stdout.mock.calls[0]?.[0])).toContain("1 pages, 0 script hashes, 1 style hashes, 0 redirects")
    } finally {
      stdout.mockRestore()
    }
  })
})
