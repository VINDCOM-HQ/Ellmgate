import { describe, expect, it } from "bun:test"
import { readdirSync } from "node:fs"
import { join } from "node:path"
import { WebSearchPolicy } from "../schemas/web-search-policy"
import policyFixtures from "./parity-fixtures/policy-decisions.json"

const FIXTURES_DIR = join(import.meta.dir, "parity-fixtures")
const CONSUMED_FIXTURE_FILES = ["policy-decisions.json", "shell-egress.json"]

const FIXTURE_POLICY_BASE = {
  mode: "blocklist",
  blockedDomains: [],
  allowedDomains: [],
  blockedCategories: [],
  categoryPack: null,
  threatFeedPack: null,
  enforcement: "enforce",
  recordSearchTerms: false,
  allowLocalServices: true,
}

function asPolicy(value: unknown): WebSearchPolicy.Managed {
  return WebSearchPolicy.Managed.parse({ ...FIXTURE_POLICY_BASE, ...(value as Record<string, unknown>) })
}

describe("web search parity fixtures: inventory", () => {
  it("holds only fixture files that a parity suite consumes", () => {
    expect(readdirSync(FIXTURES_DIR).sort()).toEqual([...CONSUMED_FIXTURE_FILES].sort())
  })

  it("references every declared policy and no missing ones", () => {
    const referenced = new Set(policyFixtures.cases.map((testCase) => testCase.policy))
    expect([...referenced].sort()).toEqual(Object.keys(policyFixtures.policies).sort())
  })
})

describe("web search parity fixtures: policy decisions", () => {
  const policies: Record<string, unknown> = policyFixtures.policies
  for (const testCase of policyFixtures.cases) {
    it(testCase.description, () => {
      const policy = asPolicy(policies[testCase.policy])
      expect(WebSearchPolicy.isBlocked(testCase.url, policy)).toBe(testCase.blocked)
    })
  }
})

describe("web search parity fixtures: managed normalisation", () => {
  const policies: Record<string, unknown> = policyFixtures.policies
  for (const testCase of policyFixtures.cases) {
    it(`survives the managed mapper: ${testCase.description}`, () => {
      const raw = asPolicy(policies[testCase.policy])
      const managed = {
        ...raw,
        blockedDomains: WebSearchPolicy.normalizeDomainList(raw.blockedDomains),
        allowedDomains: WebSearchPolicy.normalizeDomainList(raw.allowedDomains),
      }
      expect(WebSearchPolicy.isBlocked(testCase.url, managed)).toBe(testCase.blocked)
    })
  }
})
