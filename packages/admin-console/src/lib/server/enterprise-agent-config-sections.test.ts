import { beforeEach, describe, expect, it, mock } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { ManagedConfigV2 } from "@vindcom/platform-core/config/managed-config-v2"
import type { ManagedConfigSections } from "@vindcom/platform-core/config/managed-config-v2-sections"
import type {
  AgentConfigExtensionsModule,
  AgentConfigSectionProvider,
} from "@vindcom/platform-core/enterprise-contracts/agent-config-sections"
import type { License } from "@vindcom/platform-core/schemas/license"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

const EXTENSION_KEY = "exampleExtension"
const EXTENSION_FEATURE: License.FeatureFlagKey = "advisor"

const EXTENSION_SECTION: ManagedConfigSections.ExtensionSection = {
  enabled: true,
  mode: "enabled",
  labels: [],
}

function forged<T>(json: string): T {
  return JSON.parse(json)
}

const state: {
  extensionsFailure: Error | null
  providerLoads: number
  warnings: { message: string; fields: Record<string, unknown> }[]
} = { extensionsFailure: null, providerLoads: 0, warnings: [] }

function provider(overrides: Partial<AgentConfigSectionProvider> = {}): AgentConfigSectionProvider {
  return {
    key: EXTENSION_KEY,
    feature: EXTENSION_FEATURE,
    contribution: async () => ({ section: EXTENSION_SECTION, etagPart: "enabled" }),
    ...overrides,
  }
}

const installedExtensions: AgentConfigExtensionsModule = {
  sectionSources: [
    {
      feature: EXTENSION_FEATURE,
      load: async () => {
        state.providerLoads += 1
        return provider()
      },
    },
  ],
  personaDefaultSources: [],
}

mock.module("#lib/server/enterprise/loaders/agent-config-extensions.ts", () => ({
  loadOptionalAgentConfigExtensions: async () => {
    if (state.extensionsFailure instanceof EnterpriseEditionRequired) return null
    if (state.extensionsFailure) throw state.extensionsFailure
    return installedExtensions
  },
}))

mock.module("#lib/server/enterprise/loaders/shadow-ai.ts", () => ({
  loadShadowAi: async () => {
    throw new EnterpriseEditionRequired()
  },
}))

mock.module("#lib/server/license-features.ts", () => ({
  getEffectiveLicenseContext: async () => ({ features: { [EXTENSION_FEATURE]: true } }),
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
  SEAM_AGENT_CONFIG_SOURCES,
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

function source(load: () => Promise<AgentConfigSectionProvider>, feature: License.FeatureFlagKey = EXTENSION_FEATURE) {
  return { feature, load }
}

beforeEach(() => {
  state.extensionsFailure = null
  state.providerLoads = 0
  state.warnings = []
})

describe("collectEnterpriseAgentConfigSections", () => {
  it("emits no extension section when the Enterprise module is absent", async () => {
    state.extensionsFailure = new EnterpriseEditionRequired()
    const result = await collectEnterpriseAgentConfigSections("tenant-1", licensed)
    expect(result).toEqual({ sections: {}, etagParts: [] })
    expect(EXTENSION_KEY in result.sections).toBe(false)
  })

  it("emits no extension section and never loads the provider when the feature is unlicensed", async () => {
    const result = await collectEnterpriseAgentConfigSections("tenant-1", unlicensed)
    expect(result).toEqual({ sections: {}, etagParts: [] })
    expect(state.providerLoads).toBe(0)
  })

  it("merges the extension section and etag part when the module is present and licensed", async () => {
    const result = await collectEnterpriseAgentConfigSections("tenant-1", only(EXTENSION_FEATURE))
    expect(result.sections).toEqual({ [EXTENSION_KEY]: EXTENSION_SECTION })
    expect(result.etagParts).toEqual([`${EXTENSION_KEY}:enabled`])
  })

  it("delivers the section under extensions and the managed config v2 contract accepts it", async () => {
    const changed = { ...EXTENSION_SECTION, mode: "mandatory" }
    const sources = [
      source(async () => provider({ contribution: async () => ({ section: changed, etagPart: "enabled:mandatory" }) })),
    ]
    const result = await collectEnterpriseAgentConfigSections("tenant-1", licensed, sources)
    expect(result).toEqual({
      sections: { [EXTENSION_KEY]: changed },
      etagParts: [`${EXTENSION_KEY}:enabled:mandatory`],
    })
    expect(state.warnings).toEqual([])
    const fixture = JSON.parse(
      readFileSync(join(import.meta.dir, "../../../../engine-config-rs/fixtures/managed-config.v2.json"), "utf8"),
    )
    const parsed = ManagedConfigV2.parse({ ...fixture, extensions: result.sections })
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(parsed.data.extensions[EXTENSION_KEY]).toEqual(changed)
  })

  it("keeps the etag part but omits the key when the provider has no section", async () => {
    const sources = [
      source(async () => provider({ contribution: async () => ({ section: undefined, etagPart: "disabled" }) })),
    ]
    const result = await collectEnterpriseAgentConfigSections("tenant-1", licensed, sources)
    expect(result).toEqual({ sections: {}, etagParts: [`${EXTENSION_KEY}:disabled`] })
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
        provider({ contribution: async () => ({ section: { ...EXTENSION_SECTION, labels: ["t"] }, etagPart: "x" }) }),
      ),
    ]
    const result = await collectEnterpriseAgentConfigSections("tenant-1", licensed, sources)
    expect(result.sections).toEqual({ [EXTENSION_KEY]: EXTENSION_SECTION })
    expect(state.warnings.map((w) => w.fields.reason)).toEqual(["duplicate_key"])
  })

  it("refuses a provider whose declared feature is not licensed", async () => {
    const sources = [source(async () => provider({ feature: "shadowAi" }))]
    const result = await collectEnterpriseAgentConfigSections("tenant-1", only(EXTENSION_FEATURE), sources)
    expect(result).toEqual({ sections: {}, etagParts: [] })
  })

  it("does not hide unrelated failures", async () => {
    state.extensionsFailure = new Error("unexpected")
    await expect(collectEnterpriseAgentConfigSections("tenant-1", licensed)).rejects.toThrow("unexpected")
  })

  it("refuses an Enterprise section that is not an object", async () => {
    const sources = [
      source(async () => provider({ contribution: async () => ({ section: forged('"yes"'), etagPart: "x" }) })),
    ]
    const result = await collectEnterpriseAgentConfigSections("tenant-1", licensed, sources)
    expect(result).toEqual({ sections: {}, etagParts: [`${EXTENSION_KEY}:x`] })
    expect(state.warnings.map((w) => w.fields.reason)).toEqual(["invalid_shape"])
  })

  it("refuses an Enterprise section whose name is outside the extension pattern", async () => {
    const sources = [source(async () => provider({ key: forged('"Bad-Name"') }))]
    const result = await collectEnterpriseAgentConfigSections("tenant-1", licensed, sources)
    expect(result).toEqual({ sections: {}, etagParts: ["Bad-Name:enabled"] })
    expect(state.warnings.map((w) => w.fields.reason)).toEqual(["invalid_shape"])
  })
})

describe("the Shadow AI catalogue section", () => {
  const catalogueProvider: AgentConfigSectionProvider = {
    key: "shadowAiCatalogue",
    feature: "shadowAi",
    contribution: async () => ({
      section: {
        schemaVersion: 2,
        catalogueVersion: "2026.12.1",
        entries: [
          {
            id: "custom.mcp.acme.internal-tools",
            name: "Acme internal tools",
            vendor: "Acme",
            source: "mcp_server",
            match: { npm: ["@acme/internal-tools-mcp"], pypi: [], commands: [], urlHosts: [] },
            provenance: [],
            controls: [],
          },
        ],
      },
      etagPart: "2026.12.1:abc",
    }),
  }

  it("is registered for the shadowAi licence feature", () => {
    expect(SEAM_AGENT_CONFIG_SOURCES.map((entry) => entry.feature)).toContain("shadowAi")
  })

  it("lands under extensions.shadowAiCatalogue when licensed", async () => {
    const result = await collectEnterpriseAgentConfigSections("tenant", only("shadowAi"), [
      source(async () => catalogueProvider, "shadowAi"),
    ])
    expect(Object.keys(result.sections)).toEqual(["shadowAiCatalogue"])
    expect(result.etagParts).toEqual(["shadowAiCatalogue:2026.12.1:abc"])
  })

  it("is left out without the shadowAi licence", async () => {
    const result = await collectEnterpriseAgentConfigSections("tenant", only(EXTENSION_FEATURE), [
      source(async () => catalogueProvider, "shadowAi"),
    ])
    expect(result.sections).toEqual({})
  })
})

describe("etag part collectors", () => {
  it("returns the same parts as the section collector", async () => {
    expect(await collectEnterpriseAgentConfigEtagParts("tenant-1", licensed)).toEqual([`${EXTENSION_KEY}:enabled`])
  })

  it("resolves the tenant licence for the HEAD path", async () => {
    expect(await collectTenantEnterpriseAgentConfigEtagParts("tenant-1")).toEqual([`${EXTENSION_KEY}:enabled`])
  })

  it("returns no parts in Community", async () => {
    state.extensionsFailure = new EnterpriseEditionRequired()
    expect(await collectTenantEnterpriseAgentConfigEtagParts("tenant-1")).toEqual([])
  })
})

describe("COMMUNITY_AGENT_CONFIG_KEYS", () => {
  it("reserves the Community config and bootstrap keys", () => {
    for (const key of ["version", "personas", "gateway", "trustedCaCertificates"]) {
      expect(COMMUNITY_AGENT_CONFIG_KEYS.has(key)).toBe(true)
    }
  })

  it("does not reserve an Enterprise extension key", () => {
    expect(COMMUNITY_AGENT_CONFIG_KEYS.has(EXTENSION_KEY)).toBe(false)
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
