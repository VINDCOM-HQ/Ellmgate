import { describe, expect, it } from "bun:test"
import { resolve } from "node:path"
import { loadPack } from "../case/pack"
import { gateFailures, packCoverage } from "./gate"

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..", "..")
const CORE_PACK = resolve(import.meta.dir, "..", "..")

describe("the Community control catalogue", () => {
  it("has a case, a named test or a written waiver for every control on every surface it lists", () => {
    const report = packCoverage(REPO_ROOT, [loadPack(REPO_ROOT, CORE_PACK)])
    expect(report.cells.length).toBeGreaterThan(0)
    expect(gateFailures(report)).toEqual([])
  })
})
