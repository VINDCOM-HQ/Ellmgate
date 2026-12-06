import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { buildFixtures, FIXTURES_PATH, serialiseFixtures } from "../scripts/language-policy-fixtures"

describe("language policy fixture file", () => {
  it("matches the generator output, so the gateway reads current expectations", () => {
    const onDisk = JSON.parse(readFileSync(FIXTURES_PATH, "utf8"))
    const generated = JSON.parse(serialiseFixtures(buildFixtures()))
    expect(onDisk).toEqual(generated)
  })
})
