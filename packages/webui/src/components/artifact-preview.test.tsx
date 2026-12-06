import { describe, expect, it } from "bun:test"
import { ARTIFACT_SANDBOX, artifactCsp, artifactPreviewSrcDoc, withArtifactCsp } from "./artifact-preview-csp"

function cspOf(document: string): string {
  return /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(document)?.[1] ?? ""
}

describe("artifact preview CSP", () => {
  it("injects a restrictive CSP into an HTML fragment's srcdoc", () => {
    const doc = artifactPreviewSrcDoc({ kind: "html", code: "<p>hi</p><img src='https://evil.example/x.png'>" })
    const csp = cspOf(doc)
    expect(csp).toContain("default-src 'none'")
    expect(csp).toContain("connect-src 'none'")
    expect(csp).toContain("img-src data: blob:")
    expect(csp).toContain("form-action 'none'")
    expect(csp).toContain("style-src 'unsafe-inline'")
    expect(csp).not.toContain("https:")
  })

  it("puts the policy before any model-supplied head content in a full document", () => {
    const doc = artifactPreviewSrcDoc({
      kind: "html",
      code: '<html lang="en"><head><script src="https://evil.example/a.js"></script></head><body></body></html>',
    })
    expect(doc.indexOf("Content-Security-Policy")).toBeLessThan(doc.indexOf("<script"))
    expect(doc.indexOf('<html lang="en">')).toBeLessThan(doc.indexOf("Content-Security-Policy"))
  })

  it("covers SVG artifacts", () => {
    expect(cspOf(artifactPreviewSrcDoc({ kind: "svg", code: "<svg></svg>" }))).toContain("default-src 'none'")
  })

  it("allows inline scripts only while the sandbox has no allow-same-origin", () => {
    expect(ARTIFACT_SANDBOX).not.toContain("allow-same-origin")
    expect(artifactCsp(ARTIFACT_SANDBOX)).toContain("script-src 'unsafe-inline'")
    expect(artifactCsp("allow-scripts allow-same-origin")).toContain("script-src 'none'")
  })

  it("removes meta refresh redirects", () => {
    const doc = withArtifactCsp(
      '<meta http-equiv="refresh" content="0;url=https://evil.example/?d=1"><p>x</p>',
      ARTIFACT_SANDBOX,
    )
    expect(doc).not.toContain("refresh")
    expect(doc.startsWith('<meta http-equiv="Content-Security-Policy"')).toBe(true)
  })
})
