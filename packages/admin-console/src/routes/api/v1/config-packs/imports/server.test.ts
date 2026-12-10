import { beforeEach, describe, expect, it, mock } from "bun:test"
import * as actualConfigPack from "#lib/server/config-pack.ts"
import {
  TENANT,
  buildRequest,
  harness,
  installRouteMocks,
  resetHarness,
} from "../../../../../../test/helpers/agents-md-route-harness"

installRouteMocks()

const applied: Array<{ tenantId: string; sections: string[]; strategy: string }> = []
const memoryBefore = { compactionModel: "model-a", sessionRetentionDays: 30 }
const memoryAfter = { compactionModel: "model-b", sessionRetentionDays: 30 }

mock.module("#lib/server/config-pack.ts", () => ({
  ...actualConfigPack,
  applyPackWithAudit: async (tenantId: string, _yaml: string, sections: string[], strategy: string) => {
    applied.push({ tenantId, sections, strategy })
    const results = Object.fromEntries(
      sections.map((section) => [
        section,
        { created: section === "personas" ? 2 : 0, updated: 0, skipped: 0, errors: [] },
      ]),
    )
    if (!sections.includes("memoryConfig")) return { results, memoryAudit: null }
    return {
      results: { ...results, memoryConfig: { created: 0, updated: 1, skipped: 0, errors: [] } },
      memoryAudit: { section: "memory", before: memoryBefore, after: memoryAfter, changed: ["compactionModel"] },
    }
  },
}))

const { POST } = await import("./+server")

const PATH = "/api/v1/config-packs/imports"

function post(body: unknown, options: { csrf?: boolean } = {}) {
  return POST({ request: buildRequest(PATH, "POST", body, options) } as never)
}

const VALID = { yaml: "version: 1", sections: ["personas"], strategy: "overwrite" }

beforeEach(() => {
  resetHarness()
  applied.length = 0
})

describe("POST /api/v1/config-packs/imports", () => {
  it("refuses unauthenticated, non-admin and CSRF-less requests", async () => {
    harness.authMode = "unauthenticated"
    expect((await post(VALID)).status).toBe(401)
    harness.authMode = "member"
    expect((await post(VALID)).status).toBe(403)
    harness.authMode = "admin"
    expect((await post(VALID, { csrf: false })).status).toBe(403)
    expect(applied).toEqual([])
  })

  it.each([
    ["an empty pack", { ...VALID, yaml: "" }],
    ["no sections", { ...VALID, sections: [] }],
    ["an unknown strategy", { ...VALID, strategy: "merge" }],
    ["an unknown field", { ...VALID, tenantId: "99990000-0000-4000-8000-000000000009" }],
  ])("rejects %s with 400", async (_label, body) => {
    expect((await post(body)).status).toBe(400)
    expect(applied).toEqual([])
  })

  it("rejects a pack over 5 MB with 400 and accepts one at the limit", async () => {
    const atLimit = `version: 1\n#${"x".repeat(5_000_000 - 12)}`
    expect(atLimit.length).toBe(5_000_000)
    expect((await post({ ...VALID, yaml: `${atLimit}x` })).status).toBe(400)
    expect(applied).toEqual([])
    expect((await post({ ...VALID, yaml: atLimit })).status).toBe(200)
    expect(applied).toHaveLength(1)
  })

  it("applies the pack only to the caller's tenant", async () => {
    const response = await post(VALID)
    expect(response.status).toBe(200)
    expect(applied).toEqual([{ tenantId: TENANT, sections: ["personas"], strategy: "overwrite" }])
    expect(harness.published).toEqual([{ tenantId: TENANT, source: "config-pack" }])
    expect(harness.audits).toHaveLength(1)
    expect(harness.audits[0]?.details).toEqual({
      sections: ["personas"],
      strategy: "overwrite",
      change: { v: 1, fields: ["personas"], masked: [] },
    })
  })

  it("names the changed sections and memory settings without their values", async () => {
    const response = await post({ ...VALID, sections: ["personas", "skills", "memoryConfig"] })
    expect(response.status).toBe(200)
    expect(harness.audits[0]?.details?.change).toEqual({
      v: 1,
      fields: ["memoryConfig.compactionModel", "personas", "memoryConfig"],
      masked: [],
    })
    expect(JSON.stringify(harness.audits[0]?.details)).not.toContain("model-b")
  })
})
