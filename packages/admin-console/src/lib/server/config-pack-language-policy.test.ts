import { beforeEach, describe, expect, mock, test } from "bun:test"
import { parse } from "yaml"
import { LanguagePolicy } from "@vindcom/platform-core/schemas/language-policy"

mock.module("#db", () => ({
  db: () => {
    throw new Error("Database access was not expected")
  },
  withTenantDbTransaction: async () => {
    throw new Error("Tenant transaction was not expected")
  },
}))

type Stored = { policy: LanguagePolicy.Managed; configured: boolean; updatedAt: string | null }

const TENANT = "11110000-0000-4000-8000-000000000001"
let stored: Stored = { policy: LanguagePolicy.DEFAULTS, configured: false, updatedAt: null }
const replaced: Array<{ tenantId: string; policy: LanguagePolicy.Managed }> = []

mock.module("#lib/server/language-policy.ts", () => ({
  loadLanguagePolicy: async () => stored,
  createLanguagePolicyIfAbsent: async () => {
    throw new Error("A skip import was not expected")
  },
  replaceLanguagePolicy: async (tenantId: string, policy: LanguagePolicy.Managed) => {
    replaced.push({ tenantId, policy })
    const created = !stored.configured
    const before = stored.policy
    stored = { policy, configured: true, updatedAt: null }
    return { before, after: stored, created }
  },
}))

const { applyPack, assemblePack, previewPack, parsePackLanguagePolicy, SECTION_DESCRIPTORS, SECTION_KEYS } =
  await import("./config-pack")

const meta = { name: "Pack", description: "", exportedBy: "admin@example.test" }

const fullPolicy: LanguagePolicy.Managed = {
  enabled: true,
  language: "en-AU",
  spelling: "au",
  formality: "formal",
  forbiddenCharacters: ["—", "’", "★"],
  forbiddenPhrases: ["delve", "it's worth noting"],
  styleGuide: "Use short sentences.\nPrefer active voice.",
}

beforeEach(() => {
  stored = { policy: LanguagePolicy.DEFAULTS, configured: false, updatedAt: null }
  replaced.length = 0
})

describe("language policy config pack section", () => {
  test("is a supported, described settings section", () => {
    expect(SECTION_KEYS).toContain("languagePolicy")
    expect(SECTION_DESCRIPTORS.find((section) => section.key === "languagePolicy")).toEqual({
      key: "languagePolicy",
      label: "Language & Style",
      group: "settings",
      description: "Response language, spelling, tone and wording rules",
    })
  })

  test("is left out of the export when no policy has been saved", async () => {
    const yaml = await assemblePack(TENANT, ["languagePolicy"], meta)
    expect(parse(yaml).languagePolicy).toBeUndefined()
  })

  test("round trips a saved policy through export then import into another tenant", async () => {
    stored = { policy: fullPolicy, configured: true, updatedAt: "2026-10-03T00:00:00.000Z" }
    const yaml = await assemblePack(TENANT, ["languagePolicy"], meta)
    expect(parse(yaml).languagePolicy).toEqual(fullPolicy)
    expect(previewPack(yaml).sections.languagePolicy).toEqual({ count: 1, valid: true, errors: [] })

    stored = { policy: LanguagePolicy.DEFAULTS, configured: false, updatedAt: null }
    const target = "22220000-0000-4000-8000-000000000002"
    const result = await applyPack(target, yaml, ["languagePolicy"], "overwrite")
    expect(result.languagePolicy).toEqual({ created: 1, updated: 0, skipped: 0, errors: [] })
    expect(replaced).toEqual([{ tenantId: target, policy: fullPolicy }])
  })

  test("reports an update when an overwrite import replaces the existing policy", async () => {
    stored = { policy: LanguagePolicy.DEFAULTS, configured: true, updatedAt: null }
    const yaml = `version: 1\nmeta:\n  name: P\nlanguagePolicy:\n  enabled: true\n  language: en-GB\n`
    const result = await applyPack(TENANT, yaml, ["languagePolicy"], "overwrite")
    expect(result.languagePolicy).toEqual({ created: 0, updated: 1, skipped: 0, errors: [] })
  })

  test("fills fields missing from an older or partial section with the defaults", () => {
    expect(parsePackLanguagePolicy({ language: "en-NZ", unknownFutureField: 1 })).toEqual({
      ...LanguagePolicy.DEFAULTS,
      language: "en-NZ",
    })
  })

  test("reports a missing section for packs exported before the section existed", async () => {
    const yaml = `version: 1\nmeta:\n  name: Old\nconfigLists: []\n`
    const result = await applyPack(TENANT, yaml, ["languagePolicy"], "overwrite")
    expect(result.languagePolicy?.errors).toEqual(["Section not found in pack"])
    expect(replaced).toEqual([])
  })

  test.each([
    ["a list instead of an object", "languagePolicy:\n  - en-AU\n", "Expected an object"],
    ["a malformed language tag", "languagePolicy:\n  language: 'en AU; drop'\n", "Invalid language policy: language"],
    ["an unknown formality", "languagePolicy:\n  formality: shouty\n", "Invalid language policy: formality"],
  ])("rejects %s without writing", async (_label, section, message) => {
    const yaml = `version: 1\nmeta:\n  name: Bad\n${section}`
    const result = await applyPack(TENANT, yaml, ["languagePolicy"], "overwrite")
    expect(result.languagePolicy?.created).toBe(0)
    expect(result.languagePolicy?.errors[0]).toStartWith(message)
    expect(replaced).toEqual([])
  })
})
