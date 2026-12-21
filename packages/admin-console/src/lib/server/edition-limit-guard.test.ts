import { beforeEach, describe, expect, it, mock } from "bun:test"
import { HOME_TENANT_ID, createFakeDb } from "#lib/server/route-access.test-fixture.ts"
import * as actualLicense from "#lib/server/license-features.ts"
import type { LicenseTransaction } from "#lib/server/license-enforcement.ts"
import { ApiError } from "@vindcom/platform-core/http/api-error"

const licence = { licensed: true, tier: "community" }
const id = (prefix: string, n: number) => `${prefix}000000-0000-4000-8000-00000000000${n}`
const rows = (prefix: string, count: number, extra: (n: number) => Record<string, unknown> = () => ({})) =>
  Array.from({ length: count }, (_, index) => ({
    id: id(prefix, index + 1),
    tenantId: HOME_TENANT_ID,
    createdAt: new Date(`2026-01-0${index + 1}T00:00:00Z`),
    ...extra(index + 1),
  }))

const tables: Record<string, Record<string, unknown>[]> = {
  llm_config: rows("11", 3),
  agent_persona: [
    ...rows("22", 2, (n) => ({ name: `custom-${n}` })),
    { id: id("23", 1), tenantId: HOME_TENANT_ID, name: "build", createdAt: new Date("2026-01-01") },
    { id: id("23", 2), tenantId: HOME_TENANT_ID, name: "general", createdAt: new Date("2026-01-01") },
  ],
  policy: rows("33", 4),
}
const fake = createFakeDb(tables)

mock.module("#db", () => ({ db: fake.db }))
mock.module("#lib/server/license-features.ts", () => ({
  ...actualLicense,
  getEffectiveLicenseContext: async () => ({ ...licence }),
}))

const { EditionLimitGuard } = await import("./edition-limit-guard")

const tx = () => fake.db() as unknown as LicenseTransaction

async function refusalOf(run: () => Promise<void>): Promise<ApiError | null> {
  try {
    await run()
    return null
  } catch (error) {
    if (error instanceof ApiError) return error
    throw error
  }
}

beforeEach(() => {
  licence.licensed = true
  licence.tier = "community"
  tables.policy = rows("33", 4)
})

describe("EditionLimitGuard.assertCanAdd", () => {
  it("refuses a fourth model in Community with the licence refusal shape", async () => {
    const error = await refusalOf(() => EditionLimitGuard.assertCanAdd(tx(), HOME_TENANT_ID, "models", ["gpt"]))
    expect(error?.status).toBe(403)
    expect(error?.code).toBe("license_required")
    expect(error?.message).toBe(
      "Community Edition allows up to 3 models. Remove one, or activate Enterprise to add more.",
    )
    expect(error?.details).toEqual({ requirement: "edition_limit", resource: "models", limit: 3 })
  })

  it("allows the fifth policy and refuses the sixth", async () => {
    expect(await refusalOf(() => EditionLimitGuard.assertCanAdd(tx(), HOME_TENANT_ID, "policies", ["p5"]))).toBeNull()
    tables.policy = rows("33", 5)
    expect(
      (await refusalOf(() => EditionLimitGuard.assertCanAdd(tx(), HOME_TENANT_ID, "policies", ["p6"])))?.status,
    ).toBe(403)
  })

  it("refuses when the tenant is already over the limit", async () => {
    tables.policy = rows("33", 7)
    expect(
      (await refusalOf(() => EditionLimitGuard.assertCanAdd(tx(), HOME_TENANT_ID, "policies", ["p8"])))?.status,
    ).toBe(403)
  })

  it("does not count built-in personas and counts a former console seed as custom", async () => {
    const custom = await refusalOf(() =>
      EditionLimitGuard.assertCanAdd(tx(), HOME_TENANT_ID, "customPersonas", ["custom-3"]),
    )
    expect(custom?.details).toEqual({ requirement: "edition_limit", resource: "customPersonas", limit: 2 })
    expect(
      await refusalOf(() => EditionLimitGuard.assertCanAdd(tx(), HOME_TENANT_ID, "customPersonas", ["explore"])),
    ).toBeNull()
    expect(
      (await refusalOf(() => EditionLimitGuard.assertCanAdd(tx(), HOME_TENANT_ID, "customPersonas", ["documentation"])))
        ?.status,
    ).toBe(403)
  })

  it("never limits Enterprise", async () => {
    licence.tier = "enterprise"
    tables.policy = rows("33", 9)
    expect(await refusalOf(() => EditionLimitGuard.assertCanAdd(tx(), HOME_TENANT_ID, "models", ["gpt"]))).toBeNull()
    expect(await refusalOf(() => EditionLimitGuard.assertCanAdd(tx(), HOME_TENANT_ID, "policies", ["p"]))).toBeNull()
  })

  it("applies the Community limit once an Enterprise licence lapses", async () => {
    licence.tier = "enterprise"
    licence.licensed = false
    expect(
      (await refusalOf(() => EditionLimitGuard.assertCanAdd(tx(), HOME_TENANT_ID, "models", ["gpt"])))?.status,
    ).toBe(403)
  })
})

describe("EditionLimitGuard.importRefusal", () => {
  it("refuses a pack that adds past the limit", async () => {
    expect(await EditionLimitGuard.importRefusal(tx(), HOME_TENANT_ID, "policies", ["a", "b"], false)).toContain(
      "limit of 5 policies",
    )
    expect(await EditionLimitGuard.importRefusal(tx(), HOME_TENANT_ID, "policies", ["a"], false)).toBeNull()
  })

  it("counts only the pack when it replaces everything", async () => {
    tables.policy = rows("33", 7)
    expect(
      await EditionLimitGuard.importRefusal(tx(), HOME_TENANT_ID, "policies", ["a", "b", "c", "d", "e"], true),
    ).toBeNull()
    expect(
      await EditionLimitGuard.importRefusal(tx(), HOME_TENANT_ID, "policies", ["a", "b", "c", "d", "e", "f"], true),
    ).toContain("was not imported")
  })

  it("lets a pack of only provided personas through and stops custom ones past the limit", async () => {
    expect(
      await EditionLimitGuard.importRefusal(tx(), HOME_TENANT_ID, "customPersonas", ["build", "plan"], false),
    ).toBeNull()
    expect(await EditionLimitGuard.importRefusal(tx(), HOME_TENANT_ID, "customPersonas", ["x"], false)).toContain(
      "2 custom personas",
    )
  })

  it("imports anything in Enterprise", async () => {
    licence.tier = "enterprise"
    expect(
      await EditionLimitGuard.importRefusal(
        tx(),
        HOME_TENANT_ID,
        "policies",
        Array.from({ length: 20 }, (_, n) => `p${n}`),
        true,
      ),
    ).toBeNull()
  })
})
