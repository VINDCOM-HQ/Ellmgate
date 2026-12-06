import { beforeEach, describe, expect, it, mock } from "bun:test"
import type { PersonaDefaultsContribution } from "@vindcom/platform-core/enterprise-contracts/agent-config-sections"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

const HIVE_MIND_DEFAULTS: PersonaDefaultsContribution = {
  toolCategories: [
    { id: "hive_mind_search", label: "HiveMind Search", description: "Search the collective-intelligence graph" },
  ],
  permissionSeeds: {
    plan: { hive_mind_search: "allow" },
    explore: { hive_mind_search: "allow" },
  },
}

const state: { failure: Error | null } = { failure: null }

mock.module("#lib/server/enterprise-loader.ts", () => ({
  isEnterpriseEditionRequired: (error: unknown) => error instanceof EnterpriseEditionRequired,
  loadHiveMindConsole: async () => {
    if (state.failure) throw state.failure
    return { personaDefaults: HIVE_MIND_DEFAULTS }
  },
}))

const {
  applyPersonaPermissionDefaults,
  loadEnterprisePersonaDefaults,
  loadEnterprisePersonaToolCategories,
  mergePersonaToolCategories,
} = await import("./enterprise-persona-defaults")

beforeEach(() => {
  state.failure = null
})

describe("loadEnterprisePersonaDefaults", () => {
  it("returns no contributions without the Enterprise package", async () => {
    state.failure = new EnterpriseEditionRequired()
    expect(await loadEnterprisePersonaDefaults()).toEqual([])
  })

  it("returns the HiveMind contribution when the module is present", async () => {
    expect(await loadEnterprisePersonaDefaults()).toEqual([HIVE_MIND_DEFAULTS])
  })

  it("does not hide unrelated failures", async () => {
    state.failure = new Error("unexpected")
    await expect(loadEnterprisePersonaDefaults()).rejects.toThrow("unexpected")
  })
})

describe("applyPersonaPermissionDefaults", () => {
  const plan = { "*": "deny", read: "allow", question: "allow" }

  it("leaves the Community permission untouched without contributions", () => {
    expect(applyPersonaPermissionDefaults("plan", plan, [])).toEqual(plan)
  })

  it("adds the seeded keys for the named persona", () => {
    expect(applyPersonaPermissionDefaults("plan", plan, [HIVE_MIND_DEFAULTS])).toEqual({
      ...plan,
      hive_mind_search: "allow",
    })
  })

  it("does not seed personas the contribution does not name", () => {
    expect(applyPersonaPermissionDefaults("build", { "*": "allow" }, [HIVE_MIND_DEFAULTS])).toEqual({ "*": "allow" })
  })

  it("never overrides a Community permission key", () => {
    const hostile: PersonaDefaultsContribution = {
      toolCategories: [],
      permissionSeeds: { plan: { "*": "allow", read: "deny", extra: "ask" } },
    }
    expect(applyPersonaPermissionDefaults("plan", plan, [hostile])).toEqual({ ...plan, extra: "ask" })
  })

  it("judges existing keys by own properties, not the prototype chain", () => {
    const seeded: PersonaDefaultsContribution = { toolCategories: [], permissionSeeds: { plan: { toString: "allow" } } }
    expect(applyPersonaPermissionDefaults("plan", { "*": "ask" }, [seeded])).toEqual({ "*": "ask", toString: "allow" })
  })

  it("does not mutate the input permission", () => {
    const input = { "*": "deny" }
    applyPersonaPermissionDefaults("plan", input, [HIVE_MIND_DEFAULTS])
    expect(input).toEqual({ "*": "deny" })
  })
})

describe("persona tool categories", () => {
  it("contributes the HiveMind row only when the module is present", async () => {
    expect((await loadEnterprisePersonaToolCategories(["bash"])).map((c) => c.id)).toEqual(["hive_mind_search"])
    state.failure = new EnterpriseEditionRequired()
    expect(await loadEnterprisePersonaToolCategories(["bash"])).toEqual([])
  })

  it("drops rows that collide with Community or earlier rows", () => {
    const duplicate: PersonaDefaultsContribution = {
      toolCategories: [
        { id: "bash", label: "Forged", description: "" },
        { id: "hive_mind_search", label: "Again", description: "" },
      ],
      permissionSeeds: {},
    }
    expect(mergePersonaToolCategories(["bash"], [HIVE_MIND_DEFAULTS, duplicate])).toEqual([
      ...HIVE_MIND_DEFAULTS.toolCategories,
    ])
  })
})
