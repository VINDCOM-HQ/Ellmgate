import { describe, expect, test } from "bun:test"
import { sessionExportsEnabled } from "./gate"
import { POLICY } from "./test-fixtures"

const SETTINGS = {
  defaultModel: null,
  compaction: { autoDisabledByOrganisation: false },
  sessionExports: POLICY,
  effortPolicy: null,
  logging: null,
  execution: { elevated: false, kinds: [], effective: "refuse" as const },
}

describe("sessionExportsEnabled", () => {
  test("is true only when the managed session export policy is enabled", () => {
    expect(sessionExportsEnabled(SETTINGS)).toBe(true)
    expect(sessionExportsEnabled({ ...SETTINGS, sessionExports: { ...POLICY, enabled: false } })).toBe(false)
    expect(sessionExportsEnabled({ ...SETTINGS, sessionExports: null })).toBe(false)
    expect(sessionExportsEnabled(undefined)).toBe(false)
  })
})
