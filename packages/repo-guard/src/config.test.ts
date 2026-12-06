import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { parseConfig } from "./config"
import { REPO_ROOT, testConfig } from "./testing/helpers"
import { FILE_RULE_IDS } from "./types"

const raw = JSON.parse(readFileSync(join(REPO_ROOT, "guard.config.json"), "utf8"))

describe("guard.config.json", () => {
  it("validates the configured rules and compiles every file rule, missing ones disabled", () => {
    const config = testConfig()
    const known = new Set<string>(FILE_RULE_IDS)
    expect(Object.keys(config.rules).filter((id) => !known.has(id))).toEqual([])
    expect(Object.keys(config.compiled).sort()).toEqual([...FILE_RULE_IDS].sort())
    const unconfigured = FILE_RULE_IDS.filter((id) => !(id in config.rules))
    expect(unconfigured.filter((id) => config.compiled[id].enabled)).toEqual([])
  })

  it("classifies test and generated paths", () => {
    const config = testConfig()
    expect(config.isTestPath("packages/a/src/x.test.ts")).toBe(true)
    expect(config.isTestPath("packages/gateway/src/admin_tests.rs")).toBe(true)
    expect(config.isTestPath("packages/a/src/x.ts")).toBe(false)
    expect(config.isGeneratedPath("packages/sdk/js/src/generated/types.gen.ts")).toBe(true)
  })

  it("rejects unknown keys and rule ids", () => {
    expect(() => parseConfig({ ...raw, extra: true })).toThrow("guard.config.json is invalid")
    expect(() => parseConfig({ ...raw, rules: { ...raw.rules, "no-such-rule": { enabled: true } } })).toThrow()
  })

  it("rejects malformed domains and hex colours", () => {
    expect(() => parseConfig({ ...raw, ownedDomains: { flaggedSha256: ["not a hash"] } })).toThrow()
    expect(() => parseConfig({ ...raw, brandHex: { banned: ["red"] } })).toThrow()
  })

  it("names no private tree path", () => {
    expect(readFileSync(join(REPO_ROOT, "guard.config.json"), "utf8")).not.toMatch(/priv\//)
  })
})
