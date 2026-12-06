import { describe, expect, it, mock } from "bun:test"

mock.module("#db", () => ({
  db: () => {
    throw new Error("no database in this test")
  },
}))

const { BuiltInPersonaSeeds } = await import("./built-in-persona-seeds")
const { chooseDefaultPersona, defaultPersonaCandidates, defaultToKeepWhenSeeding, organisationDefaultName } =
  await import("./default-persona")

const persona = (name: string, extra: Record<string, unknown> = {}) => ({
  id: `${name}-id`,
  name,
  prompt: `You are ${name}.`,
  mode: "primary",
  enabled: true,
  hidden: false,
  model: null,
  permission: null,
  ...extra,
})

const tenant = (extra: Record<string, unknown> = {}) => ({
  defaultPersonaName: null,
  consoleAssistantPersonaName: null,
  disabledNativeAgents: [],
  defaultAgents: {},
  ...extra,
})

const seededBuiltIns = () =>
  BuiltInPersonaSeeds.seeds("tenant").map((seed) =>
    persona(seed.name, { mode: seed.mode, permission: seed.permission ?? null }),
  )

const reversed = <T>(rows: readonly T[]): T[] => [...rows].reverse()

describe("default persona resolution", () => {
  it("prefers the per-app default, then the organisation default", () => {
    expect(
      defaultPersonaCandidates(tenant({ defaultAgents: { tui: "coder" }, defaultPersonaName: "org" }), "tui"),
    ).toEqual(["coder", "org"])
    expect(defaultPersonaCandidates(tenant({ defaultPersonaName: "org" }), "webui")).toEqual(["org"])
    expect(defaultPersonaCandidates(tenant(), undefined)).toEqual([])
  })

  it("an explicit organisation default always wins, a built-in included", () => {
    const rows = [persona("analyst"), ...seededBuiltIns()]
    expect(chooseDefaultPersona(tenant({ defaultPersonaName: "build" }), rows, "webui")?.name).toBe("build")
    expect(chooseDefaultPersona(tenant({ defaultPersonaName: "plan" }), rows, undefined)?.name).toBe("plan")
  })

  it("without an explicit choice falls back to the tenant's own personas before the seeded built-ins", () => {
    const rows = [persona("writer"), persona("analyst"), ...seededBuiltIns()]
    expect(chooseDefaultPersona(tenant(), rows, "webui")?.name).toBe("analyst")
    expect(chooseDefaultPersona(tenant({ defaultPersonaName: "ghost" }), rows, undefined)?.name).toBe("analyst")
  })

  it("seeding the built-in agents never changes the fallback", () => {
    const before = [persona("conformance", { permission: { "*": "deny" } })]
    const after = [...before, ...seededBuiltIns()]
    const settings = tenant()
    for (const app of [undefined, "webui", "tui", "bots"] as const) {
      expect(chooseDefaultPersona(settings, after, app)?.name).toBe(chooseDefaultPersona(settings, before, app)?.name)
    }
  })

  it("resolves the same persona whatever order the rows were created or seeded in", () => {
    const rows = [persona("zeta"), persona("alpha-2"), persona("alpha"), ...seededBuiltIns()]
    const settings = tenant()
    expect(chooseDefaultPersona(settings, rows, undefined)?.name).toBe("alpha")
    expect(chooseDefaultPersona(settings, reversed(rows), undefined)?.name).toBe("alpha")
    const builtInsOnly = seededBuiltIns()
    expect(chooseDefaultPersona(settings, builtInsOnly, undefined)?.name).toBe("build")
    expect(chooseDefaultPersona(settings, reversed(builtInsOnly), undefined)?.name).toBe("build")
  })

  it("orders names case-insensitively, then by code point, never by locale", () => {
    const rows = [persona("Zed"), persona("alpha"), persona("Beta")]
    expect(chooseDefaultPersona(tenant(), rows, undefined)?.name).toBe("alpha")
    expect(chooseDefaultPersona(tenant(), reversed(rows), undefined)?.name).toBe("alpha")
    const tied = [persona("analyst"), persona("Analyst")]
    expect(chooseDefaultPersona(tenant(), tied, undefined)?.name).toBe("Analyst")
    expect(chooseDefaultPersona(tenant(), reversed(tied), undefined)?.name).toBe("Analyst")
  })

  it("uses the built-in agents, build first, only when the tenant has no usable persona of its own", () => {
    const rows = [persona("helper", { mode: "subagent" }), ...seededBuiltIns()]
    expect(chooseDefaultPersona(tenant(), rows, "webui")?.name).toBe("build")
    expect(chooseDefaultPersona(tenant({ disabledNativeAgents: ["build"] }), rows, "webui")?.name).toBe("plan")
  })

  it("skips the console assistant, hidden personas, sub-agents and disabled built-ins", () => {
    const rows = [
      persona("build"),
      persona("assistant"),
      persona("secret", { hidden: true }),
      persona("helper", { mode: "subagent" }),
      persona("writer"),
    ]
    const configured = tenant({
      defaultAgents: { webui: "assistant" },
      defaultPersonaName: "secret",
      consoleAssistantPersonaName: "assistant",
      disabledNativeAgents: ["build"],
    })
    expect(chooseDefaultPersona(configured, rows, "webui")?.name).toBe("writer")
    expect(chooseDefaultPersona(tenant({ defaultAgents: { webui: "helper" } }), rows, "webui")?.name).toBe(
      "assistant",
    )
  })

  it("returns nothing only when the tenant has no usable primary persona at all", () => {
    expect(chooseDefaultPersona(tenant(), [persona("helper", { mode: "subagent" })], "webui")).toBeUndefined()
  })
})

describe("organisation default sent to the engine", () => {
  it("names the explicit organisation default when it is usable", () => {
    expect(organisationDefaultName(tenant({ defaultPersonaName: "plan" }), seededBuiltIns())).toBe("plan")
  })

  it("names the console's own fallback when there is no explicit choice", () => {
    const rows = [persona("conformance"), ...seededBuiltIns()]
    expect(organisationDefaultName(tenant(), rows)).toBe("conformance")
  })

  it("names nothing when no persona is usable", () => {
    expect(organisationDefaultName(tenant(), [persona("helper", { mode: "subagent" })])).toBeUndefined()
  })
})

describe("default to keep when the built-in agents are seeded", () => {
  it("keeps nothing when seeding does not change the default", () => {
    const existing = [persona("conformance")]
    expect(defaultToKeepWhenSeeding(tenant(), existing, seededBuiltIns())).toBeUndefined()
  })

  it("keeps the agent that was the default before a missing built-in was restored", () => {
    const existing = [persona("plan")]
    const missing = seededBuiltIns().filter((row) => row.name !== "plan")
    expect(chooseDefaultPersona(tenant(), [...existing, ...missing], undefined)?.name).toBe("build")
    expect(defaultToKeepWhenSeeding(tenant(), existing, missing)).toBe("plan")
  })

  it("never overrides an admin's explicit choice", () => {
    const existing = [persona("plan")]
    const missing = seededBuiltIns().filter((row) => row.name !== "plan")
    expect(defaultToKeepWhenSeeding(tenant({ defaultPersonaName: "build" }), existing, missing)).toBeUndefined()
  })

  it("keeps nothing when there was no default to keep", () => {
    expect(defaultToKeepWhenSeeding(tenant(), [], seededBuiltIns())).toBeUndefined()
  })
})
