import { beforeEach, describe, expect, it, mock } from "bun:test"
import { HOME_TENANT_ID, createFakeDb } from "#lib/server/route-access.test-fixture.ts"
import * as actualLicense from "#lib/server/license-features.ts"

const licence = { licensed: true, tier: "community" }

const model = (n: number, day: number) => ({
  id: `11111111-0000-4000-8000-00000000000${n}`,
  tenantId: HOME_TENANT_ID,
  createdAt: new Date(`2026-01-0${day}T00:00:00Z`),
})

const persona = (n: number, name: string, day: number) => ({
  id: `22222222-0000-4000-8000-00000000000${n}`,
  tenantId: HOME_TENANT_ID,
  name,
  enabled: true,
  createdAt: new Date(`2026-01-0${day}T00:00:00Z`),
})

const fake = createFakeDb({
  llm_config: [model(1, 1), model(2, 2), model(3, 3), model(4, 4), model(5, 5)],
  agent_persona: [
    persona(1, "build", 1),
    persona(2, "plan", 1),
    persona(3, "general", 1),
    persona(4, "explore", 1),
    persona(5, "alpha", 2),
    persona(6, "beta", 3),
    persona(7, "gamma", 4),
  ],
  policy: [{ id: "33333333-0000-4000-8000-000000000001", tenantId: HOME_TENANT_ID, createdAt: new Date("2026-01-01") }],
  tenant: [
    {
      id: HOME_TENANT_ID,
      defaultPersonaName: "gamma",
      consoleAssistantPersonaName: null,
      defaultAgents: {},
    },
  ],
})

mock.module("#db", () => ({ db: fake.db }))
mock.module("#lib/server/license-features.ts", () => ({
  ...actualLicense,
  getEffectiveLicenseContext: async () => ({ ...licence }),
}))

const { EditionLimitState } = await import("./edition-limit-state")

beforeEach(() => {
  licence.licensed = true
  licence.tier = "community"
})

describe("EditionLimitState persona classification", () => {
  it("never counts the built-in persona rows", () => {
    for (const name of ["build", "plan", "general", "explore"]) {
      expect(EditionLimitState.isCustomPersona(name)).toBe(false)
    }
    expect(EditionLimitState.isCustomPersona("my-agent")).toBe(true)
  })

  it("counts a kept row of a formerly seeded persona as custom, now that the engine ships that persona", () => {
    for (const name of ["orchestrator", "security-review", "code-review", "documentation", "test-writer"]) {
      expect(EditionLimitState.isCustomPersona(name)).toBe(true)
    }
  })

  it("pins the organisation default, the console assistant and the per-app defaults in that order", () => {
    expect(
      EditionLimitState.pinnedPersonaNames({
        defaultPersonaName: " alpha ",
        consoleAssistantPersonaName: "helper",
        defaultAgents: { desktop: "beta" },
      }),
    ).toEqual(["alpha", "helper", "beta"])
    expect(
      EditionLimitState.pinnedPersonaNames({
        defaultPersonaName: "",
        consoleAssistantPersonaName: null,
        defaultAgents: null,
      }),
    ).toEqual([])
  })

  it("pauses the newest custom personas and keeps the pinned default", () => {
    const rows = [persona(5, "alpha", 2), persona(6, "beta", 3), persona(7, "gamma", 4), persona(1, "build", 1)]
    const pins = { defaultPersonaName: "gamma", consoleAssistantPersonaName: null, defaultAgents: null }
    expect([...EditionLimitState.pausedPersonas(rows, "community", pins)]).toEqual([persona(6, "beta", 3).id])
    expect([...EditionLimitState.pausedPersonas(rows, "enterprise", pins)]).toEqual([])
  })

  it("never pauses a built-in persona, however many there are", () => {
    const rows = [persona(1, "build", 9), persona(2, "plan", 9), persona(3, "general", 9), persona(5, "alpha", 1)]
    const pins = { defaultPersonaName: null, consoleAssistantPersonaName: null, defaultAgents: null }
    expect([...EditionLimitState.pausedPersonas(rows, "community", pins)]).toEqual([])
  })

  it("pauses an edited former seed kept as a custom persona once it is over the cap", () => {
    const rows = [persona(5, "alpha", 1), persona(6, "beta", 2), persona(4, "code-review", 3)]
    const pins = { defaultPersonaName: null, consoleAssistantPersonaName: null, defaultAgents: null }
    expect([...EditionLimitState.pausedPersonas(rows, "community", pins)]).toEqual([persona(4, "code-review", 3).id])
  })

  it("reports an effective disabled flag without touching the stored row", () => {
    const rows = [persona(5, "alpha", 2), { ...persona(6, "beta", 3), enabled: false }]
    const effective = EditionLimitState.withEffectiveEnabled(rows, new Set([rows[0]!.id, rows[1]!.id]))
    expect(effective.map((row) => row.enabled)).toEqual([false, false])
    expect(rows[0]!.enabled).toBe(true)
  })
})

describe("EditionLimitState from the database", () => {
  it("pauses models past the third in Community and none in Enterprise", async () => {
    expect([...(await EditionLimitState.pausedModelIds(HOME_TENANT_ID))].sort()).toEqual([
      model(4, 4).id,
      model(5, 5).id,
    ])
    licence.tier = "enterprise"
    expect([...(await EditionLimitState.pausedModelIds(HOME_TENANT_ID))]).toEqual([])
  })

  it("treats a lapsed Enterprise licence as Community", async () => {
    licence.tier = "enterprise"
    licence.licensed = false
    expect((await EditionLimitState.pausedModelIds(HOME_TENANT_ID)).size).toBe(2)
  })

  it("keeps the tenant default custom persona and pauses the next newest", async () => {
    expect([...(await EditionLimitState.pausedPersonaIds(HOME_TENANT_ID))]).toEqual([persona(6, "beta", 3).id])
  })

  it("drops paused rows from a looked-up model list", async () => {
    const rows = [model(1, 1), model(5, 5)]
    expect((await EditionLimitState.effectiveModelRows(HOME_TENANT_ID, rows)).map((row) => row.id)).toEqual([
      model(1, 1).id,
    ])
    expect(await EditionLimitState.effectiveModelRows(HOME_TENANT_ID, [])).toEqual([])
  })

  it("reports usage with counts, the limit and the paused ids", async () => {
    expect(await EditionLimitState.usage(HOME_TENANT_ID, "models")).toEqual({
      edition: "community",
      resource: "models",
      limit: 3,
      count: 5,
      pausedIds: [model(4, 4).id, model(5, 5).id],
    })
    expect(await EditionLimitState.usage(HOME_TENANT_ID, "customPersonas")).toMatchObject({ limit: 2, count: 3 })
    expect(await EditionLimitState.usage(HOME_TENANT_ID, "policies")).toEqual({
      edition: "community",
      resource: "policies",
      limit: 5,
      count: 1,
      pausedIds: [],
    })
    licence.tier = "enterprise"
    expect(await EditionLimitState.usage(HOME_TENANT_ID, "models")).toMatchObject({
      edition: "enterprise",
      limit: null,
      pausedIds: [],
    })
  })
})
