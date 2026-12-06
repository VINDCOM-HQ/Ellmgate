import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { buildFixtures, FIXTURES_PATH, serialiseFixtures } from "../scripts/context-policy-fixtures"
import { ContextPolicy } from "../src/schemas/context-policy"

describe("context policy fixture file", () => {
  it("matches the generator output, so the engine and gateway read current expectations", () => {
    const onDisk = JSON.parse(readFileSync(FIXTURES_PATH, "utf8"))
    const generated = JSON.parse(serialiseFixtures(buildFixtures()))
    expect(onDisk).toEqual(generated)
  })

  it("covers every runtime with a default and a configured threshold, both ways", () => {
    const { cases } = buildFixtures()
    for (const runtime of ContextPolicy.Runtime.options) {
      const own = cases.filter((testCase) => testCase.runtime === runtime)
      expect(own.some((testCase) => testCase.thresholdPercent === null)).toBe(true)
      expect(own.some((testCase) => testCase.thresholdPercent !== null)).toBe(true)
      expect(own.some((testCase) => testCase.expected)).toBe(true)
      expect(own.some((testCase) => !testCase.expected)).toBe(true)
    }
  })

  it("gives every case a unique name", () => {
    const names = buildFixtures().cases.map((testCase) => testCase.name)
    expect(new Set(names).size).toBe(names.length)
  })
})
