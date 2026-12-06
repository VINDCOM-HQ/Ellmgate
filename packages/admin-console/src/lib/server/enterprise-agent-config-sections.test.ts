import { beforeEach, describe, expect, it, mock } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { ManagedConfigV2 } from "@vindcom/platform-core/config/managed-config-v2"
import type { ManagedConfigSections } from "@vindcom/platform-core/config/managed-config-v2-sections"
import type { AgentConfigSectionProvider } from "@vindcom/platform-core/enterprise-contracts/agent-config-sections"
import type { License } from "@vindcom/platform-core/schemas/license"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

const HIVE_MIND_SECTION: ManagedConfigSections.HiveMind = {
  enabled: true,
  participationMode: "enabled",
  collections: [],
  projects: [],
  teams: [],
}

function forged<T>(json: string): T {
  return JSON.parse(json)
}

const state: {
  consoleFailure: Error | null
  consoleLoads: number
  warnings: { message: string; fields: Record<string, unknown> }[]
} = { consoleFailure: null, consoleLoads: 0, warnings: [] }

function provider(overrides: Partial<AgentConfigSectionProvider> = {}): AgentConfigSectionProvider {
  return {
    key: "hiveMind",
    feature: "hiveMind",
    contribution: async () => ({ section: HIVE_MIND_SECTION, etagPart: "enabled" }),
    ...overrides,
  }
}

mock.module("#lib/server/enterprise-loader.ts", () => ({
  isEnterpriseEditionRequired: (error: unknown) => error instanceof EnterpriseEditionRequired,
  loadHiveMindConsole: async () => {
    state.consoleLoads += 1
    if (state.consoleFailure) throw state.consoleFailure
    return { agentConfig: provider() }
  },
}))

mock.module("#lib/server/license-features.ts", () => ({
  getEffectiveLicenseContext: async () => ({ features: { hiveMind: true } }),
  hasLicenseFeature: (ctx: { features: Record<string, boolean> }, feature: string) => ctx.features[feature] === true,
}))

mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    info: () => {},
    debug: () => {},
    error: () => {},
    warn: (message: string, fields: Record<string, unknown>) => {
      state.warnings.push({ message, fields })
    },
  },
}))

const {
  AGENT_CONFIG_ROUTE_KEYS,
  COMMUNITY_AGENT_CONFIG_KEYS,
  collectEnterpriseAgentConfigEtagParts,
  collectEnterpriseAgentConfigSections,
  collectTenantEnterpriseAgentConfigEtagParts,
} = await import("./enterprise-agent-config-sections")

const licensed = (): boolean => true
const unlicensed = (): boolean => false
const only =
  (...features: License.FeatureFlagKey[]) =>
  (feature: License.FeatureFlagKey): boolean =>
    features.includes(feature)

function source(load: () => Promise<AgentConfigSectionProvider>, feature: License.FeatureFlagKey = "hiveMind") {
  return { feature, load }
}

beforeEach(() => {
  state.consoleFailure = null
  state.consoleLoads = 0
  state.warnings = []
})

describe("collectEnterpriseAgentConfigSections", () => {
  it("emits no hiveMind key when the Enterprise module is absent", async () => {
    state.consoleFailure = new EnterpriseEditionRequired()
    const result = await collectEnterpriseAgentConfigSections("tenant-1", licensed)
    expect(result).toEqual({ sections: {}, etagParts: [] })
    expect("hiveMind" in result.sections).toBe(false)
  })

  it("emits no hiveMind key and never loads the module when the feature is unlicensed", async () => {
    const result = await collectEnterpriseAgentConfigSections("tenant-1", unlicensed)
    expect(result).toEqual({ sections: {}, etagParts: [] })
    expect(state.consoleLoads).toBe(0)
  })

  it("merges the HiveMind section and etag part when the module is present and licensed", async () => {
    const result = await collectEnterpriseAgentConfigSections("tenant-1", only("hiveMind"))
    expect(result.sections).toEqual({ hiveMind: HIVE_MIND_SECTION })
    expect(result.etagParts).toEqual(["hiveMind:enabled"])
  })

  it("delivers mandatory participation under extensions and the managed config v2 contract accepts it", async () => {
    const mandatory: ManagedConfigSections.HiveMind = { ...HIVE_MIND_SECTION, participationMode: "mandatory" }
    const sources = [
      source(async () =>
        provider({ contribution: async () => ({ section: mandatory, etagPart: "enabled:mandatory" }) }),
      ),
    ]
    const result = await collectEnterpriseAgentConfigSections("tenant-1", licensed, sources)
    expect(result).toEqual({ sections: { hiveMind: mandatory }, etagParts: ["hiveMind:enabled:mandatory"] })
    expect(state.warnings).toEqual([])
    const fixture = JSON.parse(
      readFileSync(join(import.meta.dir, "../../../../engine-config-rs/fixtures/managed-config.v2.json"), "utf8"),
    )
    const parsed = ManagedConfigV2.parse({ ...fixture, extensions: result.sections })
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(parsed.data.extensions.hiveMind?.participationMode).toBe("mandatory")
  })

  it("keeps the etag part but omits the key when the provider has no section", async () => {
    const sources = [
      source(async () => provider({ contribution: async () => ({ section: undefined, etagPart: "disabled" }) })),
    ]
    const result = await collectEnterpriseAgentConfigSections("tenant-1", licensed, sources)
    expect(result).toEqual({ sections: {}, etagParts: ["hiveMind:disabled"] })
  })

  it("refuses a provider key that collides with a Community config key", async () => {
    const sources = [source(async () => provider({ key: forged('"personas"') }))]
    const result = await collectEnterpriseAgentConfigSections("tenant-1", licensed, sources)
    expect(result).toEqual({ sections: {}, etagParts: [] })
    expect(state.warnings).toEqual([
      { message: "enterprise agent config section refused", fields: { key: "personas", reason: "reserved_key" } },
    ])
  })

  it("refuses a second provider claiming the same key", async () => {
    const sources = [
      source(async () => provider()),
      source(async () =>
        provider({ contribution: async () => ({ section: { ...HIVE_MIND_SECTION, teams: ["t"] }, etagPart: "x" }) }),
      ),
    ]
    const result = await collectEnterpriseAgentConfigSections("tenant-1", licensed, sources)
    expect(result.sections).toEqual({ hiveMind: HIVE_MIND_SECTION })
    expect(state.warnings.map((w) => w.fields.reason)).toEqual(["duplicate_key"])
  })

  it("refuses a provider whose declared feature is not licensed", async () => {
    const sources = [source(async () => provider({ feature: "shadowAi" }))]
    const result = await collectEnterpriseAgentConfigSections("tenant-1", only("hiveMind"), sources)
    expect(result).toEqual({ sections: {}, etagParts: [] })
  })

  it("does not hide unrelated failures", async () => {
    state.consoleFailure = new Error("unexpected")
    await expect(collectEnterpriseAgentConfigSections("tenant-1", licensed)).rejects.toThrow("unexpected")
  })

  it("refuses an Enterprise section whose shape is not the typed extension", async () => {
    const sources = [
      source(async () =>
        provider({ contribution: async () => ({ section: forged('{"enabled":"yes"}'), etagPart: "x" }) }),
      ),
    ]
    const result = await collectEnterpriseAgentConfigSections("tenant-1", licensed, sources)
    expect(result).toEqual({ sections: {}, etagParts: ["hiveMind:x"] })
    expect(state.warnings.map((w) => w.fields.reason)).toEqual(["invalid_shape"])
  })
})

describe("etag part collectors", () => {
  it("returns the same parts as the section collector", async () => {
    expect(await collectEnterpriseAgentConfigEtagParts("tenant-1", licensed)).toEqual(["hiveMind:enabled"])
  })

  it("resolves the tenant licence for the HEAD path", async () => {
    expect(await collectTenantEnterpriseAgentConfigEtagParts("tenant-1")).toEqual(["hiveMind:enabled"])
  })

  it("returns no parts in Community", async () => {
    state.consoleFailure = new EnterpriseEditionRequired()
    expect(await collectTenantEnterpriseAgentConfigEtagParts("tenant-1")).toEqual([])
  })
})

describe("COMMUNITY_AGENT_CONFIG_KEYS", () => {
  it("reserves the Community config and bootstrap keys", () => {
    for (const key of ["version", "personas", "gateway", "trustedCaCertificates"]) {
      expect(COMMUNITY_AGENT_CONFIG_KEYS.has(key)).toBe(true)
    }
  })

  it("does not reserve the Enterprise hiveMind key", () => {
    expect(COMMUNITY_AGENT_CONFIG_KEYS.has("hiveMind")).toBe(false)
  })
})

describe("agent config routes", () => {
  it("lists exactly the managed config v2 top-level keys", () => {
    expect([...AGENT_CONFIG_ROUTE_KEYS].sort()).toEqual(Object.keys(ManagedConfigV2.Body.shape).sort())
  })

  it("reserves the retired v2 keys so no Enterprise section can reintroduce them", () => {
    for (const key of ManagedConfigV2.RETIRED_KEYS) {
      expect(COMMUNITY_AGENT_CONFIG_KEYS.has(key)).toBe(true)
    }
  })

  it("places Enterprise sections under extensions in the shared builder", () => {
    const builder = readFileSync(join(import.meta.dir, "agent-config", "managed-config-builder.ts"), "utf8")
    expect(builder).toContain("extensions: enterprise.sections")
    expect(builder).not.toContain("...enterprise.sections")
  })

  it("refuses an Enterprise section that claims effortPolicy", async () => {
    const sources = [source(async () => provider({ key: forged('"effortPolicy"') }))]
    const result = await collectEnterpriseAgentConfigSections("tenant-1", licensed, sources)
    expect(result).toEqual({ sections: {}, etagParts: [] })
    expect(state.warnings.map((w) => w.fields)).toEqual([{ key: "effortPolicy", reason: "reserved_key" }])
  })

  it("reserves effortPolicy and licenseBlockedReason", () => {
    for (const key of ["effortPolicy", "licenseBlockedReason"]) {
      expect(COMMUNITY_AGENT_CONFIG_KEYS.has(key)).toBe(true)
    }
  })
})
