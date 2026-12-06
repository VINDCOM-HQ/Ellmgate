import { beforeEach, describe, expect, mock, test } from "bun:test"
const manifest = JSON.parse(
  await Bun.file(new URL("../../../../web-categories/pack/manifest.json", import.meta.url)).text(),
) as { version: string; sha256: string }
const categoryPack = { version: manifest.version, sha256: manifest.sha256 }

type Row = Record<string, unknown>

let storedRow: Row | null = null
const transactionTenants: string[] = []

let threatFeedLicensed = false
const activeThreatFeedPack = { sha256: "f".repeat(64), entryCount: 12, updatedAt: "2026-09-28T00:00:00.000Z" }

mock.module("#lib/server/web-threat-feeds/runtime.ts", () => ({
  threatFeedsLicensed: async () => threatFeedLicensed,
  threatFeedPackRef: async (_tenantId: string, licensed: boolean) => (licensed ? activeThreatFeedPack : null),
}))

mock.module("#db", () => ({
  withTenantDbTransaction: async (tenantId: string, run: (tx: unknown) => Promise<unknown>) => {
    transactionTenants.push(tenantId)
    return run({
      select: () => ({
        from: () => ({ where: () => ({ limit: async () => (storedRow ? [storedRow] : []) }) }),
      }),
    })
  },
}))

const { resolveWebAccessPolicy } = await import("./web-access-policy")

const tenantId = "a0000000-0000-1000-8000-000000000001"

beforeEach(() => {
  threatFeedLicensed = false
  storedRow = null
  transactionTenants.length = 0
})

describe("resolveWebAccessPolicy", () => {
  test("returns the unconfigured default when the tenant has no row", async () => {
    const policy = await resolveWebAccessPolicy(tenantId)
    expect(policy).toEqual({
      mode: "blocklist",
      blockedDomains: [],
      allowedDomains: [],
      blockedCategories: [],
      categoryPack,
      threatFeedPack: null,
      enabled: true,
      enforcement: "enforce",
      recordSearchTerms: false,
      allowLocalServices: true,
    })
    expect(transactionTenants).toEqual([tenantId])
  })

  test("serves categories by id with the bundled pack reference and no search index choice", async () => {
    storedRow = {
      mode: "blocklist",
      blockedDomains: ["Example.com"],
      blockedCategories: ["social-media", "extremism", "retired-id"],
      allowedDomains: ["www.docs.rs"],
      enabled: true,
    }
    const policy = await resolveWebAccessPolicy(tenantId)
    expect(policy).not.toHaveProperty("searchBackend")
    expect(policy).not.toHaveProperty("searxngUrl")
    expect(policy.allowedDomains).toEqual(["www.docs.rs"])
    expect(policy.blockedDomains).toEqual(["example.com"])
    expect(policy.blockedCategories).toEqual(["social-media", "extremism"])
    expect(policy.categoryPack).toEqual(categoryPack)
    expect(policy.threatFeedPack).toBeNull()
  })

  test("falls back to the blocklist for unrecognised stored values", async () => {
    storedRow = {
      mode: "denylist",
      blockedDomains: null,
      blockedCategories: null,
      allowedDomains: null,
      enabled: false,
    }
    const policy = await resolveWebAccessPolicy(tenantId)
    expect(policy).toEqual({
      mode: "blocklist",
      blockedDomains: [],
      allowedDomains: [],
      blockedCategories: [],
      categoryPack,
      threatFeedPack: null,
      enabled: false,
      enforcement: "enforce",
      recordSearchTerms: false,
      allowLocalServices: true,
    })
  })

  test("serves the active threat feed pack only when the licence includes threat feeds", async () => {
    storedRow = { mode: "blocklist", blockedDomains: [], blockedCategories: [], allowedDomains: [], enabled: true }
    expect((await resolveWebAccessPolicy(tenantId)).threatFeedPack).toBeNull()
    threatFeedLicensed = true
    expect((await resolveWebAccessPolicy(tenantId)).threatFeedPack).toEqual(activeThreatFeedPack)
    storedRow = null
    expect((await resolveWebAccessPolicy(tenantId)).threatFeedPack).toEqual(activeThreatFeedPack)
  })

  test("serves observe mode and search term recording to the gateway", async () => {
    storedRow = {
      mode: "blocklist",
      blockedDomains: ["example.com"],
      blockedCategories: [],
      allowedDomains: [],
      enabled: true,
      enforcement: "observe",
      recordSearchTerms: true,
    }
    const policy = await resolveWebAccessPolicy(tenantId)
    expect(policy.enforcement).toBe("observe")
    expect(policy.recordSearchTerms).toBe(true)
  })

  test("serves a switched off local services setting", async () => {
    storedRow = {
      mode: "blocklist",
      blockedDomains: ["example.com"],
      blockedCategories: [],
      allowedDomains: [],
      enabled: true,
      enforcement: "enforce",
      recordSearchTerms: false,
      allowLocalServices: false,
    }
    const policy = await resolveWebAccessPolicy(tenantId)
    expect(policy.allowLocalServices).toBe(false)
  })
})
