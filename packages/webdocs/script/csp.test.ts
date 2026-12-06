import { describe, expect, it } from "bun:test"
import { renderPolicy, sha256Source, staticSiteDirectives } from "@vindcom/platform-core/web/csp"
import { docsCspSources } from "./csp"

describe("docsCspSources", () => {
  it("adds WebAssembly, the Pagefind worker and data images to the shared static site policy", () => {
    const script = sha256Source("a()")
    const style = sha256Source("p{}")
    expect(renderPolicy(staticSiteDirectives({ scripts: [script], styles: [style] }, docsCspSources))).toBe(
      [
        "default-src 'none'",
        `script-src 'self' 'wasm-unsafe-eval' ${script}`,
        `style-src 'self' ${style}`,
        `style-src-elem 'self' ${style}`,
        "style-src-attr 'unsafe-inline'",
        "img-src 'self' data:",
        "font-src 'self'",
        "connect-src 'self'",
        "worker-src 'self'",
        "manifest-src 'self'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'self'",
        "frame-ancestors 'none'",
        "upgrade-insecure-requests",
      ].join("; "),
    )
  })

  it("never allows general eval or third-party origins", () => {
    const policy = renderPolicy(staticSiteDirectives({ scripts: [], styles: [] }, docsCspSources))
    expect(policy).not.toContain("'unsafe-eval'")
    expect(policy).not.toMatch(/https?:/)
  })
})
