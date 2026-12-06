import { describe, expect, it } from "bun:test"
import {
  managedSkillsFromBootstrapConfig,
  systemPromptForComposerStyle,
  webSearchPolicyFromBootstrapConfig,
  composerWebSearchToolActive,
} from "./composer-prompt-extras"

describe("systemPromptForComposerStyle", () => {
  it("returns undefined for normal", () => {
    expect(systemPromptForComposerStyle("normal")).toBeUndefined()
  })
  it("returns non-empty strings for presets", () => {
    expect(systemPromptForComposerStyle("concise")?.length).toBeGreaterThan(10)
  })
})

describe("managedSkillsFromBootstrapConfig", () => {
  it("parses name/description", () => {
    const rows = managedSkillsFromBootstrapConfig({
      managedSkills: [{ name: "alpha", description: "A" }, { name: "beta" }],
    })
    expect(rows.map((r) => r.name)).toEqual(["alpha", "beta"])
    expect(rows[0]?.description).toBe("A")
  })
  it("ignores invalid rows", () => {
    expect(managedSkillsFromBootstrapConfig({ managedSkills: [{}, { name: 1 }] })).toEqual([])
  })
})

describe("webSearchPolicyFromBootstrapConfig", () => {
  it("reads enabled flag", () => {
    expect(webSearchPolicyFromBootstrapConfig({ webSearch: { enabled: true } })).toEqual({ enabled: true })
    expect(webSearchPolicyFromBootstrapConfig({ webSearch: { enabled: false } })).toEqual({ enabled: false })
  })
  it("returns undefined when missing", () => {
    expect(webSearchPolicyFromBootstrapConfig(undefined)).toBeUndefined()
    expect(webSearchPolicyFromBootstrapConfig({})).toBeUndefined()
  })
})

describe("composerWebSearchToolActive", () => {
  it("is active only when enabled and policy allows", () => {
    expect(composerWebSearchToolActive({ enabled: true, policy: undefined })).toBe(true)
    expect(composerWebSearchToolActive({ enabled: true, policy: { enabled: true } })).toBe(true)
    expect(composerWebSearchToolActive({ enabled: false, policy: { enabled: true } })).toBe(false)
    expect(composerWebSearchToolActive({ enabled: true, policy: { enabled: false } })).toBe(false)
  })
})
