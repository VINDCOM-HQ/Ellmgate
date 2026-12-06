import { describe, it, expect } from "bun:test"
import { extractMarkdownLinks, resolveMarkdownLink, isExternalOrAnchorLink } from "./markdown-links"

describe("extractMarkdownLinks", () => {
  it("extracts relative markdown links", () => {
    const content = "See [flow](../architecture/flow.md) and [ext](https://example.com)."
    expect(extractMarkdownLinks(content)).toEqual(["../architecture/flow.md"])
  })

  it("skips anchor-only links", () => {
    const content = "[section](#ingest)"
    expect(extractMarkdownLinks(content)).toEqual([])
  })

  it("strips anchors from path links", () => {
    const content = "[model](knowledge-model.md#levels)"
    expect(extractMarkdownLinks(content)).toEqual(["knowledge-model.md"])
  })

  it("ignores image links with external URLs", () => {
    const content = "![diagram](https://cdn.example.com/d.png)"
    expect(extractMarkdownLinks(content)).toEqual([])
  })
})

describe("resolveMarkdownLink", () => {
  it("resolves relative paths from source file directory", () => {
    const resolved = resolveMarkdownLink("/repo/docs/guide/README.md", "archive/old/architecture/flow.md")
    expect(resolved).toBe("/repo/docs/guide/archive/old/architecture/flow.md")
  })

  it("resolves parent-relative paths", () => {
    const resolved = resolveMarkdownLink("/repo/docs/guide/archive/old/notes/topic.md", "../architecture/flow.md")
    expect(resolved).toBe("/repo/docs/guide/archive/old/architecture/flow.md")
  })

  it("resolves a Windows source path to the same POSIX target", () => {
    const resolved = resolveMarkdownLink(
      String.raw`D:\repo\docs\guide\archive\old\notes\topic.md`,
      "../architecture/flow.md",
    )
    expect(resolved).toBe("D:/repo/docs/guide/archive/old/architecture/flow.md")
  })

  it("does not let a parent-relative link escape the filesystem root", () => {
    expect(resolveMarkdownLink("/repo/README.md", "../../../etc/passwd")).toBe("/etc/passwd")
  })
})

describe("isExternalOrAnchorLink", () => {
  it("returns true for https links", () => {
    expect(isExternalOrAnchorLink("https://arxiv.org/pdf/2404.16130")).toBe(true)
  })

  it("returns false for relative paths", () => {
    expect(isExternalOrAnchorLink("backlog/README.md")).toBe(false)
  })
})
