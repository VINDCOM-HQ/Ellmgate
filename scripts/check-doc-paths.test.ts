import { describe, expect, it } from "bun:test"
import { join } from "node:path"
import { cleanPathToken, extractPathTokens, findPathIssues, isDocumentPath, runCli } from "./check-doc-paths.ts"

function check(tree: Record<string, string>, excludePaths: readonly string[] = []) {
  return findPathIssues({ files: Object.keys(tree), excludePaths, read: (path) => tree[path] ?? "", allow: [] })
}

describe("check-doc-paths", () => {
  it("cleans line numbers, anchors and trailing slashes, and skips globs and placeholders", () => {
    expect(cleanPathToken("packages/gateway/src/main.rs:42")).toBe("packages/gateway/src/main.rs")
    expect(cleanPathToken("docs/a.md#part")).toBe("docs/a.md")
    expect(cleanPathToken("packages/ui/")).toBe("packages/ui")
    expect(cleanPathToken("packages/{a,b}/x.ts")).toBeNull()
    expect(cleanPathToken("packages/<name>/x.ts")).toBeNull()
    expect(cleanPathToken("lib/server/auth.ts")).toBeNull()
  })

  it("only reads public documentation", () => {
    expect(isDocumentPath("docs/architecture/x.md")).toBe(true)
    expect(isDocumentPath("packages/gateway/README.md")).toBe(true)
    expect(isDocumentPath("packages/gateway/src/x.md")).toBe(false)
    expect(isDocumentPath("README.md")).toBe(true)
  })

  it("marks history lines and skips fenced code", () => {
    const tokens = extractPathTokens("`packages/a/x.ts` was removed\n```\n`packages/b/y.ts`\n```\nsee `packages/c/z.ts`")
    expect(tokens.map((token) => [token.path, token.history])).toEqual([
      ["packages/a/x.ts", true],
      ["packages/c/z.ts", false],
    ])
  })

  it("reports a missing path and a path inside an excluded tree", () => {
    const result = check(
      {
        "docs/a.md": "Read `packages/gateway/src/gone.rs` and `docker/secret/x.rs` and `packages/gateway/src/main.rs`.",
        "packages/gateway/src/main.rs": "",
        "docker/secret/x.rs": "",
      },
      ["docker"],
    )
    expect(result.issues.map((issue) => `${issue.kind}:${issue.token}`)).toEqual([
      "missing:packages/gateway/src/gone.rs",
      "excluded:docker/secret/x.rs",
    ])
  })

  it("accepts package-relative script paths, generated paths and history lines", () => {
    const result = check({
      "docs/a.md": "Run `scripts/startup.ts`, keep `packages/admin-console/.env`, and `packages/old/x.ts` was deleted.",
      "packages/admin-console/package.json": "{}",
      "packages/admin-console/scripts/startup.ts": "",
    })
    expect(result.issues).toEqual([])
  })

  it("honours the allowlist", () => {
    const result = findPathIssues({
      files: ["docs/a.md"],
      excludePaths: [],
      read: () => "Create `packages/x/config.toml`.",
      allow: [{ file: "docs/a.md", path: "packages/x/config.toml", reason: "created by the operator during setup" }],
    })
    expect(result.issues).toEqual([])
  })

  it("passes on the repository", () => {
    expect(runCli(join(import.meta.dir, ".."), [])).toBe(0)
  })
})
