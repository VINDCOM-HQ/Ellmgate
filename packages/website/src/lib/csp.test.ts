import { describe, expect, it } from "bun:test"
import { renderPolicy, sha256Source, staticSiteDirectives } from "@vindcom/platform-core/web/csp"
import { websiteCspSources } from "./csp"

describe("websiteCspSources", () => {
  it("adds nothing to the shared static site policy", () => {
    const script = sha256Source("a()")
    const style = sha256Source("p{}")
    expect(renderPolicy(staticSiteDirectives({ scripts: [script], styles: [style] }, websiteCspSources))).toBe(
      [
        "default-src 'none'",
        `script-src 'self' ${script}`,
        `style-src 'self' ${style}`,
        `style-src-elem 'self' ${style}`,
        "style-src-attr 'unsafe-inline'",
        "img-src 'self'",
        "font-src 'self'",
        "connect-src 'self'",
        "manifest-src 'self'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'self'",
        "frame-ancestors 'none'",
        "upgrade-insecure-requests",
      ].join("; "),
    )
  })
})
