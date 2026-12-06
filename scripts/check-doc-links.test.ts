import { describe, expect, it } from "bun:test"
import { collectAnchors, exclusionReason, extractLinks, findLinkIssues, markedDirectories, slugifyHeading } from "./check-doc-links.ts"

function check(tree: Record<string, string>, excludePaths: readonly string[] = []) {
  const files = Object.keys(tree)
  return findLinkIssues({
    files,
    excludePaths,
    read: (path) => tree[path] ?? "",
    exists: (path) => path in tree,
  })
}

describe("check-doc-links", () => {
  it("slugifies headings the way GitHub does", () => {
    expect(slugifyHeading("Upgrading: `0157` adds triggers")).toBe("upgrading-0157-adds-triggers")
    expect(slugifyHeading("Identity & Single Sign-On")).toBe("identity--single-sign-on")
  })

  it("numbers repeated headings and ignores fenced code", () => {
    const anchors = collectAnchors("# Setup\n## Setup\n```\n# not a heading\n```\n<a id=\"Custom\"></a>")
    expect([...anchors].sort()).toEqual(["custom", "setup", "setup-1"])
  })

  it("extracts inline, reference and HTML links outside code", () => {
    const links = extractLinks('[a](one.md) `[b](two.md)`\n[ref]: three.md\n<img src="four.png" />\n```\n[c](five.md)\n```')
    expect(links.map((link) => link.target)).toEqual(["one.md", "three.md", "<four.png>"])
  })

  it("honours exclude paths and .community-exclude markers", () => {
    const marked = markedDirectories(["internal/.community-exclude", "docs/a.md"])
    expect(marked).toEqual(["internal"])
    expect(exclusionReason("internal/x.md", [], marked)).toBe("marker:internal")
    expect(exclusionReason("excluded/x.md", ["excluded"], marked)).toBe("editions:excluded")
    expect(exclusionReason("docs/a.md", ["excluded"], marked)).toBeNull()
  })

  it("resolves file links and anchors and flags a missing self anchor", () => {
    const result = check({
      "README.md": "[guide](docs/guide.md#install) [self](#top) [web](https://example.com)",
      "docs/guide.md": "# Install",
    })
    expect(result.issues.map((issue) => issue.target)).toEqual(["#top"])
    expect(result.linksChecked).toBe(2)
  })

  it("reports missing files, missing anchors and links into excluded trees", () => {
    const result = check(
      {
        "README.md": "[gone](docs/gone.md) [anchor](docs/guide.md#nope) [private](internal/notes.md) [excluded](excluded/x.md)",
        "docs/guide.md": "# Install",
        "internal/.community-exclude": "",
        "internal/notes.md": "# Notes",
        "excluded/x.md": "# X",
      },
      ["excluded"],
    )
    expect(result.issues.map((issue) => issue.kind)).toEqual(["missing", "missing-anchor", "links-into-excluded", "links-into-excluded"])
  })

  it("resolves webdocs routes and site-rooted links", () => {
    const result = check({
      "packages/webdocs/src/content/docs/index.mdx": "[a](/platform/start) [b](/platform/missing) [c](/favicon.svg)",
      "packages/webdocs/public/favicon.svg": "<svg/>",
      "packages/webdocs/src/content/docs/platform/start.mdx": "# Start",
      "packages/admin-console/static/legal/licence_enterprise.md": "[l](/legal/licence.md)",
      "packages/admin-console/static/legal/licence.md": "# Licence",
      "packages/docs/index.mdx": "[q](/quickstart) [z](/zzz)",
      "packages/docs/quickstart.mdx": "# Quickstart",
      "docs/a.md": "[root](/docs/b.md)",
    })
    expect(result.issues.map((issue) => `${issue.file}:${issue.kind}`)).toEqual([
      "packages/webdocs/src/content/docs/index.mdx:webdocs-route-missing",
      "packages/docs/index.mdx:site-route-missing",
      "docs/a.md:root-absolute",
    ])
  })
})
