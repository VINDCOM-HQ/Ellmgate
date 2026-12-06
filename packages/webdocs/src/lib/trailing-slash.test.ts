import { describe, expect, it } from "bun:test"
import { rehypeTrailingSlash, rewriteInternalLinks, withTrailingSlash, type MarkupNode } from "./trailing-slash"

describe("withTrailingSlash", () => {
  it("adds the slash the host would otherwise redirect to, keeping anchors and queries", () => {
    expect(withTrailingSlash("/admin-console/models")).toBe("/admin-console/models/")
    expect(withTrailingSlash("/admin-console/models#providers")).toBe("/admin-console/models/#providers")
    expect(withTrailingSlash("/search?q=mcp")).toBe("/search/?q=mcp")
  })

  it("leaves directory URLs, files, anchors, relative and external links alone", () => {
    expect(withTrailingSlash("/")).toBe("/")
    expect(withTrailingSlash("/tui/")).toBe("/tui/")
    expect(withTrailingSlash("/tui/#keys")).toBe("/tui/#keys")
    expect(withTrailingSlash("/sitemap-index.xml")).toBe("/sitemap-index.xml")
    expect(withTrailingSlash("/_astro/shot.webp")).toBe("/_astro/shot.webp")
    expect(withTrailingSlash("#keys")).toBe("#keys")
    expect(withTrailingSlash("../cli")).toBe("../cli")
    expect(withTrailingSlash("//cdn.example.com/x")).toBe("//cdn.example.com/x")
    expect(withTrailingSlash("https://ellmgate.ai/pricing")).toBe("https://ellmgate.ai/pricing")
  })
})

describe("rewriteInternalLinks", () => {
  const tree: MarkupNode = {
    type: "root",
    children: [
      {
        type: "element",
        tagName: "p",
        properties: {},
        children: [
          { type: "element", tagName: "a", properties: { href: "/deploy#ports", className: ["x"] }, children: [] },
          { type: "element", tagName: "img", properties: { src: "/a" }, children: [] },
          { type: "text" },
        ],
      },
      {
        type: "mdxJsxFlowElement",
        attributes: [
          { type: "mdxJsxAttribute", name: "title", value: "Install" },
          { type: "mdxJsxAttribute", name: "href", value: "/platform/getting-started" },
        ],
        children: [],
      },
    ],
  }

  it("rewrites anchors in Markdown and href attributes on MDX components", () => {
    const result = rewriteInternalLinks(tree)
    const paragraph = result.children?.[0]
    expect(paragraph?.children?.[0]?.properties).toEqual({ href: "/deploy/#ports", className: ["x"] })
    expect(paragraph?.children?.[1]?.properties).toEqual({ src: "/a" })
    expect(result.children?.[1]?.attributes?.[1]).toEqual({
      type: "mdxJsxAttribute",
      name: "href",
      value: "/platform/getting-started/",
    })
  })

  it("returns a new tree and leaves the input untouched", () => {
    const before = JSON.stringify(tree)
    const result = rehypeTrailingSlash()(tree)
    expect(result).not.toBe(tree)
    expect(JSON.stringify(tree)).toBe(before)
  })
})
