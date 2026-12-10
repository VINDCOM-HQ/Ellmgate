import { describe, expect, it } from "bun:test"
import { parseEditions } from "../../../../scripts/community/editions"
import { analyzed, joinParts, lines, ruleContext } from "../testing/helpers"
import { editionsRule, editionView } from "./editions"

const enterpriseNpm = joinParts("@vindcom", "/example-feature")
const enterpriseDir = joinParts("e", "e/example-feature")

const editions = parseEditions({
  enterpriseRoot: "ee",
  communityExport: { excludePaths: ["ee", ".github/workflows/internal-only.yml"] },
  enterprise: [{ id: "example-feature", path: enterpriseDir, npm: enterpriseNpm, crate: "example-feature-core" }],
})

const context = ruleContext({ editions: editionView(editions) })

function check(path: string, text: string, community = true): number[] {
  return lines(editionsRule.check(analyzed(path, text, { community }), context))
}

describe("editions", () => {
  it("flags Enterprise package imports, paths and crates in Community code", () => {
    const source = [
      `import { x } from "${enterpriseNpm}"`,
      `const dir = "${enterpriseDir}/src"`,
      "use example_feature_core::Thing;",
      'import { y } from "@vindcom/platform-core/schemas"',
    ].join("\n")
    expect(check("packages/a/src/a.ts", source)).toEqual([1, 2, 3])
    expect(check("packages/a/src/lib.rs", "use example_feature_core::Thing;\n")).toEqual([1])
  })

  it("flags any reference to the private tree, including in docs", () => {
    const privateTree = joinParts("pr", "iv/")
    expect(check("docs/a.md", `see ${privateTree}notes.md\n`)).toEqual([1])
    expect(check("docs/a.md", "see the private overlay docs\n")).toEqual([])
  })

  it("ignores manifest entries that the Community export strips", () => {
    const manifest = JSON.stringify(
      {
        name: "root",
        workspaces: ["packages/*", joinParts("e", "e/*")],
        dependencies: { [enterpriseNpm]: "workspace:*", zod: "4.6.7" },
        scripts: { build: `bun --cwd ${enterpriseDir} build` },
      },
      null,
      2,
    )
    const flagged = check("package.json", manifest)
    expect(flagged).toHaveLength(1)
    expect(manifest.split("\n")[(flagged[0] ?? 1) - 1]).toContain('"build"')
  })

  it("skips files outside the Community tree", () => {
    expect(editionsRule.communityOnly).toBe(true)
  })
})
