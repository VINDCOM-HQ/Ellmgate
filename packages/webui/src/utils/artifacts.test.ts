import { describe, expect, it } from "bun:test"
import { extractArtifact, artifactSrcDoc } from "./artifacts"

describe("extractArtifact", () => {
  it("returns null when there is no fenced code", () => {
    expect(extractArtifact("just some prose")).toBeNull()
    expect(extractArtifact("")).toBeNull()
  })

  it("extracts an html fenced block", () => {
    const md = "intro\n\n```html\n<h1>Hi</h1>\n```\nafter"
    const art = extractArtifact(md)
    expect(art).toEqual({ kind: "html", code: "<h1>Hi</h1>" })
  })

  it("extracts an svg fenced block", () => {
    const md = '```svg\n<svg><circle r="5"/></svg>\n```'
    const art = extractArtifact(md)
    expect(art?.kind).toBe("svg")
    expect(art?.code).toContain("<svg>")
  })

  it("treats a raw <svg> code block as svg even without a lang tag", () => {
    const md = '```\n<svg width="10"></svg>\n```'
    expect(extractArtifact(md)?.kind).toBe("svg")
  })

  it("does NOT treat ordinary code (e.g. js) as an artifact", () => {
    expect(extractArtifact("```js\nconsole.log(1)\n```")).toBeNull()
  })

  it("ignores empty fenced blocks", () => {
    expect(extractArtifact("```html\n\n```")).toBeNull()
  })

  it("returns the FIRST previewable block", () => {
    const md = "```svg\n<svg/></svg>\n```\n```html\n<b>x</b>\n```"
    expect(extractArtifact(md)?.kind).toBe("svg")
  })
})

describe("artifactSrcDoc", () => {
  it("passes through a full html document unchanged", () => {
    const code = "<html><body>hi</body></html>"
    expect(artifactSrcDoc({ kind: "html", code })).toBe(code)
  })

  it("wraps a bare html fragment in a minimal document", () => {
    const out = artifactSrcDoc({ kind: "html", code: "<h1>Hi</h1>" })
    expect(out).toContain("<!doctype html>")
    expect(out).toContain("<h1>Hi</h1>")
  })

  it("wraps svg in a document with the svg inlined in the body", () => {
    const out = artifactSrcDoc({ kind: "svg", code: "<svg></svg>" })
    expect(out).toContain("<!doctype html>")
    expect(out).toContain("<svg></svg>")
  })
})
