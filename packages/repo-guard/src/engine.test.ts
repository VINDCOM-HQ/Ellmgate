import { describe, expect, it } from "bun:test"
import { groupAllowlists } from "./allowlist"
import { mergeBaselines } from "./baseline"
import { runEngine, type EngineOptions } from "./engine"
import { ruleContext, scanFile } from "./testing/helpers"

function options(overrides: Partial<EngineOptions> = {}): EngineOptions {
  return {
    mode: "diff",
    scope: "community",
    skip: new Set(),
    context: ruleContext(),
    allowlists: groupAllowlists([]),
    baselines: mergeBaselines([]),
    ...overrides,
  }
}

const legacy = "// old comment\nconst a = 1\n// new comment\n"

describe("runEngine", () => {
  it("reports only findings on added lines in diff mode", () => {
    const file = scanFile("src/a.ts", legacy, { status: "modified", addedLines: new Set([3]) })
    const result = runEngine([file], options())
    expect(result.findings.map((found) => found.line)).toEqual([3])
  })

  it("reports every finding in repo mode", () => {
    const result = runEngine([scanFile("src/a.ts", legacy, { status: "existing" })], options({ mode: "repo" }))
    expect(result.findings.filter((found) => found.rule === "comments-ts")).toHaveLength(2)
  })

  it("lets a ratchet baseline absorb legacy findings but not growth", () => {
    const baselines = mergeBaselines([
      { rule: "comments-ts", reason: "legacy debt baseline", counts: { "src/a.ts": 2 } },
    ])
    const same = runEngine([scanFile("src/a.ts", legacy, { status: "existing" })], options({ mode: "repo", baselines }))
    expect(same.findings).toEqual([])
    const grown = `${legacy}// another\n`
    const more = runEngine(
      [scanFile("src/a.ts", grown, { status: "modified", addedLines: new Set([4]) })],
      options({ baselines }),
    )
    expect(more.findings.map((found) => found.line)).toEqual([4])
  })

  it("applies allowlist entries and records which ones were used", () => {
    const allowlists = groupAllowlists([
      {
        id: "t#0",
        rule: "comments-ts",
        path: "src/a.ts",
        match: { literal: "old comment" },
        reason: "licence header kept verbatim from upstream",
        owner: "@VINDCOM-HQ/vindcom_eng",
        added: "2026-11-13",
      },
    ])
    const result = runEngine(
      [scanFile("src/a.ts", legacy, { status: "existing" })],
      options({ mode: "repo", allowlists }),
    )
    expect(result.findings.filter((found) => found.rule === "comments-ts").map((found) => found.line)).toEqual([3])
    expect([...result.usedAllowEntries]).toEqual(["t#0"])
  })

  it("skips non-Community files in Community scope and honours skipped rules", () => {
    const internal = scanFile("x/a.ts", legacy, { community: false })
    expect(runEngine([internal], options()).scannedFiles).toBe(0)
    expect(runEngine([internal], options({ scope: "all" })).findings.length).toBeGreaterThan(0)
    const skipped = runEngine([scanFile("src/a.ts", legacy)], options({ skip: new Set(["comments-ts"]) }))
    expect(skipped.findings.filter((found) => found.rule === "comments-ts")).toEqual([])
  })

  it("exempts generated files from comment rules", () => {
    const generated = scanFile("packages/sdk/js/src/generated/types.gen.ts", "// generated\nexport type A = 1\n")
    expect(runEngine([generated], options()).findings).toEqual([])
  })
})
