import { afterEach, describe, expect, it } from "bun:test"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { type CatalogueEntry, coverage, markdownCoverage, type ProvingCase } from "./coverage"
import { Control } from "./schema"

const dirs: ScratchDir[] = []

function scratchPath(prefix: string): string {
  const dir = createScratchDirSync(prefix)
  dirs.push(dir)
  return dir.path
}

afterEach(() => {
  for (const dir of dirs.splice(0)) removeScratchDirSync(dir)
})

function entry(overrides: Partial<CatalogueEntry> = {}): CatalogueEntry {
  return {
    id: "gateway.budgets.hard-limit",
    title: "A hard budget refuses requests once spent",
    edition: "community",
    enforcedBy: "gateway",
    configuredAt: ["POST /api/v1/gateway-budget-policies"],
    surfaces: ["integration", "webui"],
    proofs: [],
    waivers: [],
    file: "controls/budgets.controls.json",
    pack: "community",
    ...overrides,
  }
}

function proving(overrides: Partial<ProvingCase> = {}): ProvingCase {
  return {
    id: "community.budgets.hard-limit",
    pack: "community",
    file: "cases/budgets/hard-limit.case.json",
    proves: ["gateway.budgets.hard-limit"],
    surfaces: ["integration"],
    ...overrides,
  }
}

describe("coverage", () => {
  it("marks each surface by the case, named test or waiver that proves it, and the rest missing", () => {
    const report = coverage("", [entry()], [proving()])
    expect(report.cells.map((cell) => [cell.surface, cell.status])).toEqual([
      ["integration", "case"],
      ["webui", "missing"],
    ])
    expect(report.problems).toEqual([])
  })

  it("counts a surface proved only by a known gap as a known gap, not as covered", () => {
    const report = coverage("", [entry({ surfaces: ["integration"] })], [proving({ knownGap: "not yet" })])
    expect(report.cells[0]?.status).toBe("known-gap")
  })

  it("counts a known gap limited to some platforms as a platform gap that keeps the gate red, naming the platforms", async () => {
    const { gateFailures } = await import("./gate")
    const report = coverage(
      "",
      [entry({ surfaces: ["integration"] })],
      [proving({ knownGap: "Windows only", knownGapPlatforms: ["win32"] })],
    )
    expect(report.cells[0]?.status).toBe("platform-gap")
    expect(report.cells[0]?.by).toEqual(["community.budgets.hard-limit (known gap on win32)"])
    expect(gateFailures(report)).toEqual([
      "gateway.budgets.hard-limit on integration: fails on a supported platform (community.budgets.hard-limit (known gap on win32))",
    ])
    const everywhere = coverage("", [entry({ surfaces: ["integration"] })], [proving({ knownGap: "not yet" })])
    expect(gateFailures(everywhere)).toHaveLength(1)
  })

  it("accepts a waiver with its reason", () => {
    const control = entry({
      surfaces: ["integration"],
      waivers: [{ surface: "integration", reason: "needs a real payment provider, which the stack cannot fake" }],
    })
    expect(coverage("", [control], []).cells[0]?.status).toBe("waived")
  })

  it("checks a named test exists and names the test", () => {
    const root = scratchPath("conformance-coverage")
    mkdirSync(join(root, "ui"))
    writeFileSync(join(root, "ui", "a.test.ts"), 'it("shows the budget notice", () => {})')
    const good = entry({
      surfaces: ["tui"],
      proofs: [{ surface: "tui", test: "ui/a.test.ts", name: "shows the budget notice" }],
    })
    const renamed = entry({
      id: "gateway.budgets.soft",
      surfaces: ["tui"],
      proofs: [{ surface: "tui", test: "ui/a.test.ts", name: "gone" }],
    })
    const missing = entry({
      id: "gateway.budgets.gone",
      surfaces: ["tui"],
      proofs: [{ surface: "tui", test: "ui/none.ts", name: "x" }],
    })
    const report = coverage(root, [good, renamed, missing], [])
    expect(report.cells[0]?.status).toBe("test")
    expect(report.problems).toEqual([
      'gateway.budgets.soft: the proof ui/a.test.ts has no test named "gone"',
      "gateway.budgets.gone: the proof ui/none.ts does not exist",
    ])
  })

  it("reports cases that prove unknown controls, run on unlisted surfaces, or prove Enterprise controls from Community", () => {
    const enterprise = entry({
      id: "enterprise.dlp.block",
      edition: "enterprise",
      pack: "enterprise",
      surfaces: ["integration"],
    })
    const report = coverage(
      "",
      [entry(), enterprise],
      [
        proving({ proves: ["gateway.unknown.thing"] }),
        proving({ surfaces: ["engine"] }),
        proving({ proves: ["enterprise.dlp.block"] }),
      ],
    )
    expect(report.problems).toEqual([
      "cases/budgets/hard-limit.case.json: proves gateway.unknown.thing, which is not in the catalogue",
      "cases/budgets/hard-limit.case.json: runs on engine, which gateway.budgets.hard-limit does not list",
      "cases/budgets/hard-limit.case.json: proves the Enterprise control enterprise.dlp.block from the community pack",
    ])
  })

  it("reports a control declared twice", () => {
    const report = coverage("", [entry(), entry({ file: "controls/other.controls.json" })], [])
    expect(report.problems).toContain(
      "control gateway.budgets.hard-limit is declared in controls/budgets.controls.json and controls/other.controls.json",
    )
  })

  it("summarises the counts and rows as markdown", () => {
    const text = markdownCoverage(coverage("", [entry()], [proving()]))
    expect(text).toContain("case: 1, known-gap: 0, test: 0, waived: 0, missing: 1")
    expect(text).toContain("| `gateway.budgets.hard-limit` | webui | missing |  |")
  })
})

describe("catalogue schema", () => {
  const base = { id: "a.b", title: "t", edition: "community", enforcedBy: "gateway", configuredAt: ["x"] }

  it("refuses a named test for a surface the cases drive", () => {
    const parsed = Control.Entry.safeParse({
      ...base,
      surfaces: ["integration"],
      proofs: [{ surface: "integration", test: "a.test.ts", name: "n" }],
    })
    expect(parsed.success).toBe(false)
  })

  it("refuses a proof or waiver for a surface the control does not list", () => {
    const parsed = Control.Entry.safeParse({
      ...base,
      surfaces: ["integration"],
      waivers: [{ surface: "tui", reason: "the terminal client never shows budgets at all" }],
    })
    expect(parsed.success).toBe(false)
  })

  it("refuses a waiver without a real reason", () => {
    const parsed = Control.Entry.safeParse({
      ...base,
      surfaces: ["tui"],
      waivers: [{ surface: "tui", reason: "later" }],
    })
    expect(parsed.success).toBe(false)
  })
})
