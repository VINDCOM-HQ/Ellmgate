import { describe, expect, test, mock, afterAll } from "bun:test"

let mockGatewayUrl: string | undefined
let mockAdvisorUpdatedAt: Date
let mockDeclarativePluginUpdatedAt: Date
let mockAgentsMdUpdatedAt = new Date("2025-01-01T00:00:00.000Z")
let mockMemoryPolicyUpdatedAt = new Date("2025-01-01T00:00:00.000Z")
let mockManagedSkillUpdatedAt = new Date("2025-01-01T00:00:00.000Z")
let mockSessionExportPolicyUpdatedAt = new Date("2025-01-01T00:00:00.000Z")
let mockNetworkProxyUpdatedAt = new Date("2025-01-01T00:00:00.000Z")
let mockLoggingUpdatedAt = new Date("2025-01-01T00:00:00.000Z")
let mockDocumentSettingsUpdatedAt = new Date("2025-01-01T00:00:00.000Z")

type MockSandboxRow = {
  id: string
  scope: "hostname" | "group" | "user"
  scopeId: string
  mode: "off" | "workspace" | "strict"
  allowNetwork: boolean
  allowHosts: string[]
  allowPaths: string[]
}
let mockSandboxRows: MockSandboxRow[] = []
let mockRegistrations: { userId: string; hostname: string }[] = []
let mockReadFailures: ReadonlyMap<string, unknown> = new Map()

import * as __actualEnv from "#runtime-env"
mock.module("#runtime-env", () => ({
  ...__actualEnv,
  env: () => ({ GATEWAY_URL: mockGatewayUrl }),
}))

let mockEnterpriseEtagParts: string[] = []
let mockCatalogueContext = 8192

mock.module("#lib/server/models-dev.ts", () => {
  const { toModelLimit } = require("#lib/server/model-limits.ts") as typeof import("#lib/server/model-limits.ts")
  const catalogue = () => ({
    openai: { models: { "gpt-test": { limit: { context: mockCatalogueContext, output: 2048 } } } },
  })
  return {
    getModelsDevData: async () => catalogue(),
    findModelLimit: (data: ReturnType<typeof catalogue>, providerId: string, modelId: string) =>
      toModelLimit(
        (data as Record<string, { models: Record<string, { limit?: unknown }> }>)[providerId]?.models[modelId],
      ),
  }
})

mock.module("#lib/server/enterprise-agent-config-sections.ts", () => ({
  collectTenantEnterpriseAgentConfigEtagParts: async () => mockEnterpriseEtagParts,
}))

let mockBundledPackSha: string | null = "a".repeat(64)
let mockThreatFeedsLicensed: boolean | Error = true
let mockActiveThreatFeedSha: string | null = null
let mockThreatFeedLookupFails = false

mock.module("#lib/server/web-category-bundle.ts", () => ({
  bundledCategoryPackRef: async () =>
    mockBundledPackSha === null ? null : { version: "2026.09.29-1", sha256: mockBundledPackSha },
}))

mock.module("#lib/server/web-threat-feeds/runtime.ts", () => ({
  threatFeedsLicensed: async () => {
    if (mockThreatFeedsLicensed instanceof Error) throw mockThreatFeedsLicensed
    return mockThreatFeedsLicensed
  },
  threatFeedPackRef: async (_tenantId: string, licensed: boolean) => {
    if (!licensed) return null
    if (mockThreatFeedLookupFails) throw new Error("threat feed state unavailable")
    return mockActiveThreatFeedSha === null
      ? null
      : { sha256: mockActiveThreatFeedSha, entryCount: 3, updatedAt: "2026-09-29T00:00:00.000Z" }
  },
}))

mock.module("#db", () => {
  const schema = require("#schema") as {
    advisorConfigTable: unknown
    declarativePluginTable: unknown
    agentsMdTemplateTable: unknown
    memoryPolicyTable: unknown
    managedSkillTable: unknown
    sandboxPolicyTable: unknown
    agentRegistrationTable: unknown
    sessionExportPolicyTable: unknown
    networkProxySettingsTable: unknown
    loggingSettingsTable: unknown
    documentSettingsTable: unknown
  }
  const fixedTs = new Date("2025-01-01T00:00:00.000Z")
  const { getTableName } = require("drizzle-orm") as typeof import("drizzle-orm")
  function makeBuilder(tenantScoped = false) {
    let rows: unknown[] = []
    let failure: unknown = undefined
    const builder: Record<string, unknown> = {
      select: () => builder,
      from: (table: unknown) => {
        failure = mockReadFailures.get(getTableName(table as never))
        if (table === schema.sandboxPolicyTable) {
          rows = mockSandboxRows.map((row) => ({ ...row }))
          return builder
        }
        if (table === schema.agentRegistrationTable) {
          rows = mockRegistrations.map((row) => ({ ...row }))
          return builder
        }
        rows = [
          {
            updatedAt:
              table === schema.advisorConfigTable
                ? mockAdvisorUpdatedAt
                : table === schema.declarativePluginTable
                  ? mockDeclarativePluginUpdatedAt
                  : table === schema.agentsMdTemplateTable
                    ? mockAgentsMdUpdatedAt
                    : table === schema.memoryPolicyTable && tenantScoped
                      ? mockMemoryPolicyUpdatedAt
                      : table === schema.managedSkillTable
                        ? mockManagedSkillUpdatedAt
                        : table === schema.sessionExportPolicyTable
                          ? mockSessionExportPolicyUpdatedAt
                          : table === schema.networkProxySettingsTable
                            ? mockNetworkProxyUpdatedAt
                            : table === schema.loggingSettingsTable
                              ? mockLoggingUpdatedAt
                              : table === schema.documentSettingsTable
                                ? mockDocumentSettingsUpdatedAt
                                : fixedTs,
            providerId: "openai",
            modelId: "gpt-test",
          },
        ]
        return builder
      },
      where: () => builder,
      limit: () => builder,
      then: (resolve: (v: unknown[]) => unknown, reject?: (e: unknown) => unknown) =>
        failure === undefined ? resolve(rows) : reject?.(failure),
      catch: (handler: (e: unknown) => unknown) =>
        failure === undefined ? Promise.resolve(rows) : Promise.reject(failure).catch(handler),
    }
    return builder
  }
  return {
    db: () => ({
      ...makeBuilder(),
      transaction: async (fn: (tx: Record<string, unknown>) => Promise<unknown>) =>
        fn({ ...makeBuilder(), execute: async () => [] }),
    }),
    withTenantDbTransaction: async (_tenantId: string, fn: (tx: Record<string, unknown>) => Promise<unknown>) =>
      fn({ ...makeBuilder(true), execute: async () => [] }),
  }
})

const {
  buildConfigETagInput,
  buildPrincipalDigestInput,
  buildSandboxPolicyDigestInput,
  computePrincipalDigest,
  computeConfigETag,
  CONFIG_PRINCIPAL_DIGEST_VERSION,
} = await import("./config-etag")

const DIGEST = '"0000000000000000"'

async function etagFor(gatewayUrl: string | undefined, advisorUpdatedAt: Date): Promise<string> {
  mockGatewayUrl = gatewayUrl
  mockAdvisorUpdatedAt = advisorUpdatedAt
  mockDeclarativePluginUpdatedAt = new Date("2025-01-01T00:00:00.000Z")
  return computeConfigETag("tenant-1")
}

async function pluginEtagFor(updatedAt: Date): Promise<string> {
  mockGatewayUrl = undefined
  mockAdvisorUpdatedAt = new Date("2025-01-01T00:00:00.000Z")
  mockDeclarativePluginUpdatedAt = updatedAt
  return computeConfigETag("tenant-1")
}

describe("buildConfigETagInput — pure assembly contract", () => {
  test("folds the gateway public URL into the ETag input as a discrete element", () => {
    expect(buildConfigETagInput([1, 2, 3], "https://gw.example.com", 0, DIGEST)).toEqual([
      "formatVersion:2",
      1,
      2,
      3,
      "gateway:https://gw.example.com",
      "policyRevision:0",
      `principalDigest:${DIGEST}`,
      "categoryPack:",
      "threatFeedPack:",
    ])
  })

  test("an unset gateway URL contributes the empty marker, distinct from any configured URL", () => {
    expect(buildConfigETagInput([1, 2, 3], "", 0, DIGEST)).toEqual([
      "formatVersion:2",
      1,
      2,
      3,
      "gateway:",
      "policyRevision:0",
      `principalDigest:${DIGEST}`,
      "categoryPack:",
      "threatFeedPack:",
    ])
    expect(buildConfigETagInput([1, 2, 3], "", 0, DIGEST)).not.toEqual(
      buildConfigETagInput([1, 2, 3], "https://gw.example.com", 0, DIGEST),
    )
  })

  test("the policy revision is a discrete element that cannot collide with a timestamp", () => {
    expect(buildConfigETagInput([1, 2, 3], "", 4, DIGEST)).not.toEqual(buildConfigETagInput([1, 2, 3], "", 5, DIGEST))
    expect(buildConfigETagInput([1, 2, 3], "", 4, DIGEST)).not.toEqual(
      buildConfigETagInput([1, 2, 3, 4], "", 3, DIGEST),
    )
  })

  test("the managed config format version is part of every ETag input", () => {
    expect(buildConfigETagInput([1], "", 0, DIGEST)[0]).toBe("formatVersion:2")
  })

  test("the principal digest is a discrete element", () => {
    expect(buildConfigETagInput([1], "", 0, '"aaaa"')).not.toEqual(buildConfigETagInput([1], "", 0, '"bbbb"'))
  })
})

describe("buildConfigETagInput — Enterprise agent config sections", () => {
  test("Community input carries no Enterprise element", () => {
    expect(buildConfigETagInput([1], "", 0, DIGEST)).not.toContainEqual(expect.stringMatching(/^enterprise:/))
    expect(buildConfigETagInput([1], "", 0, DIGEST)).not.toContainEqual(expect.stringMatching(/^exampleextension:/i))
  })

  test("each collector etag part is a discrete element", () => {
    expect(buildConfigETagInput([1], "", 0, DIGEST, ["exampleExtension:enabled"])).toContain(
      "enterprise:exampleExtension:enabled",
    )
    expect(buildConfigETagInput([1], "", 0, DIGEST, ["exampleExtension:enabled"])).not.toEqual(
      buildConfigETagInput([1], "", 0, DIGEST, ["exampleExtension:shadow"]),
    )
  })

  test("computeConfigETag folds the collector parts and honours resolved parts", async () => {
    mockGatewayUrl = undefined
    mockAdvisorUpdatedAt = new Date("2025-01-01T00:00:00.000Z")
    mockDeclarativePluginUpdatedAt = new Date("2025-01-01T00:00:00.000Z")
    mockEnterpriseEtagParts = []
    const community = await computeConfigETag("tenant-1")
    mockEnterpriseEtagParts = ["exampleExtension:enabled"]
    const enterprise = await computeConfigETag("tenant-1")
    expect(enterprise).not.toBe(community)
    expect(await computeConfigETag("tenant-1", undefined, "", [])).toBe(community)
    expect(await computeConfigETag("tenant-1", undefined, "", ["exampleExtension:enabled"])).toBe(enterprise)
    mockEnterpriseEtagParts = []
  })
})

describe("buildConfigETagInput — web category and threat feed packs", () => {
  const categoryPack = { version: "2026.09.29-1", sha256: "c".repeat(64) }
  const threatFeedPack = { sha256: "f".repeat(64), entryCount: 3, updatedAt: "2026-09-29T00:00:00.000Z" }

  test("the bundled category pack sha is a discrete element", () => {
    expect(buildConfigETagInput([1], "", 0, DIGEST, [], { categoryPack, threatFeedPack: null })).toContain(
      `categoryPack:${categoryPack.sha256}`,
    )
  })

  test("the active threat feed pack sha is a discrete element", () => {
    expect(buildConfigETagInput([1], "", 0, DIGEST, [], { categoryPack: null, threatFeedPack })).toContain(
      `threatFeedPack:${threatFeedPack.sha256}`,
    )
  })
})

describe("buildPrincipalDigestInput — content-hashed policy surface", () => {
  const older = { resourceType: "mcp_tool_grant", resourceId: "key|mcp_tool|github__create_issue", effect: "allow" }
  const newer = { resourceType: "mcp_tool_grant", resourceId: "key|mcp_tool|github__delete_repo", effect: "allow" }

  test("deleting the OLDER of two tuples changes the input — the case max(updated_at) cannot observe", () => {
    const before = buildPrincipalDigestInput([older, newer], CONFIG_PRINCIPAL_DIGEST_VERSION)
    const after = buildPrincipalDigestInput([newer], CONFIG_PRINCIPAL_DIGEST_VERSION)

    expect(after).not.toEqual(before)
  })

  test("flipping a grant's effect in place changes the input", () => {
    const allowed = buildPrincipalDigestInput([older], CONFIG_PRINCIPAL_DIGEST_VERSION)
    const denied = buildPrincipalDigestInput([{ ...older, effect: "deny" }], CONFIG_PRINCIPAL_DIGEST_VERSION)

    expect(denied).not.toEqual(allowed)
  })

  test("a role-membership tuple moving to a different subject changes the input", () => {
    const held = { resourceType: "role_subject_assignment", resourceId: "role-1|alice", effect: "active" }
    const moved = { resourceType: "role_subject_assignment", resourceId: "role-1|bob", effect: "active" }

    expect(buildPrincipalDigestInput([moved], CONFIG_PRINCIPAL_DIGEST_VERSION)).not.toEqual(
      buildPrincipalDigestInput([held], CONFIG_PRINCIPAL_DIGEST_VERSION),
    )
  })

  test("row order from the database does not affect the input", () => {
    expect(buildPrincipalDigestInput([older, newer], CONFIG_PRINCIPAL_DIGEST_VERSION)).toEqual(
      buildPrincipalDigestInput([newer, older], CONFIG_PRINCIPAL_DIGEST_VERSION),
    )
  })

  test("the digest version is folded in, so a derivation change forces every agent to re-fetch", async () => {
    const v1 = await computePrincipalDigest([older], "config-principal-digest-v1")
    const v2 = await computePrincipalDigest([older], "config-principal-digest-v2")

    expect(v2).not.toBe(v1)
  })

  test("an empty policy surface is distinct from a single-tuple surface", async () => {
    expect(await computePrincipalDigest([], CONFIG_PRINCIPAL_DIGEST_VERSION)).not.toBe(
      await computePrincipalDigest([older], CONFIG_PRINCIPAL_DIGEST_VERSION),
    )
  })
})

describe("computeConfigETag — GATEWAY_URL propagation", () => {
  test("toggling GATEWAY_URL changes the ETag even when all DB timestamps are identical", async () => {
    const advisor = new Date("2025-06-01T00:00:00.000Z")

    const etagOff = await etagFor(undefined, advisor)
    const etagOn = await etagFor("https://gw.example.com", advisor)

    expect(etagOn).not.toBe(etagOff)
  })

  test("a different gateway URL yields a different ETag (changing, not just enabling)", async () => {
    const advisor = new Date("2025-06-01T00:00:00.000Z")

    const etagA = await etagFor("https://gw-a.example.com", advisor)
    const etagB = await etagFor("https://gw-b.example.com", advisor)

    expect(etagA).not.toBe(etagB)
  })
})

describe("computeConfigETag — advisor-config propagation", () => {
  test("changing the advisor updatedAt changes the ETag with all other inputs fixed", async () => {
    const gw = "https://gw.example.com"

    const etagBefore = await etagFor(gw, new Date("2025-06-01T00:00:00.000Z"))
    const etagAfter = await etagFor(gw, new Date("2025-06-02T00:00:00.000Z"))

    expect(etagAfter).not.toBe(etagBefore)
  })

  test("an unchanged config (identical env + advisor timestamp) yields a stable ETag (no false 200s)", async () => {
    const gw = "https://gw.example.com"
    const advisor = new Date("2025-06-01T00:00:00.000Z")

    const etag1 = await etagFor(gw, advisor)
    const etag2 = await etagFor(gw, advisor)

    expect(etag2).toBe(etag1)
  })
})

describe("AGENTS.md subject digest", () => {
  test("is appended as a discrete element only when supplied", () => {
    expect(buildConfigETagInput([1], "", 0, DIGEST)).not.toContainEqual(expect.stringMatching(/^subject:/))
    expect(buildConfigETagInput([1], "", 0, DIGEST, [], undefined, "agentsMd:none")).toContain("subject:agentsMd:none")
  })

  test("a different effective template for the caller changes the ETag, the same one does not", async () => {
    mockGatewayUrl = undefined
    mockAdvisorUpdatedAt = new Date("2025-01-01T00:00:00.000Z")
    mockDeclarativePluginUpdatedAt = new Date("2025-01-01T00:00:00.000Z")
    const none = await computeConfigETag("tenant-1", undefined, "agentsMd:none")
    const first = await computeConfigETag("tenant-1", undefined, `agentsMd:${"a".repeat(64)}`)
    const again = await computeConfigETag("tenant-1", undefined, `agentsMd:${"a".repeat(64)}`)
    const second = await computeConfigETag("tenant-1", undefined, `agentsMd:${"b".repeat(64)}`)
    expect(first).not.toBe(none)
    expect(second).not.toBe(first)
    expect(again).toBe(first)
  })

  test("an AGENTS.md table change moves the ETag", async () => {
    mockGatewayUrl = undefined
    mockAdvisorUpdatedAt = new Date("2025-01-01T00:00:00.000Z")
    mockDeclarativePluginUpdatedAt = new Date("2025-01-01T00:00:00.000Z")
    mockAgentsMdUpdatedAt = new Date("2025-06-01T00:00:00.000Z")
    const before = await computeConfigETag("tenant-1", undefined, "agentsMd:none")
    mockAgentsMdUpdatedAt = new Date("2025-06-02T00:00:00.000Z")
    const after = await computeConfigETag("tenant-1", undefined, "agentsMd:none")
    mockAgentsMdUpdatedAt = new Date("2025-01-01T00:00:00.000Z")
    expect(after).not.toBe(before)
  })
})

describe("computeConfigETag — catalogue model limits", () => {
  test("the limits digest is appended as a discrete element only when supplied", () => {
    const base = buildConfigETagInput([1], "", 0, DIGEST)
    expect(buildConfigETagInput([1], "", 0, DIGEST, [], undefined, "", "")).toEqual(base)
    expect(buildConfigETagInput([1], "", 0, DIGEST, [], undefined, "", "abc")).toEqual([...base, "modelLimits:abc"])
  })

  test("a catalogue context limit change moves the ETag, an unchanged catalogue does not", async () => {
    mockCatalogueContext = 8192
    const first = await etagFor(undefined, new Date("2025-01-01T00:00:00.000Z"))
    const again = await etagFor(undefined, new Date("2025-01-01T00:00:00.000Z"))
    mockCatalogueContext = 16384
    const changed = await etagFor(undefined, new Date("2025-01-01T00:00:00.000Z"))
    mockCatalogueContext = 8192
    expect(again).toBe(first)
    expect(changed).not.toBe(first)
  })
})

describe("computeConfigETag — declarative plugin propagation", () => {
  test("changing a declarative plugin changes the config ETag", async () => {
    const before = await pluginEtagFor(new Date("2025-06-01T00:00:00.000Z"))
    const after = await pluginEtagFor(new Date("2025-06-02T00:00:00.000Z"))

    expect(after).not.toBe(before)
  })
})

async function memoryPolicyEtagFor(updatedAt: Date): Promise<string> {
  mockGatewayUrl = undefined
  mockAdvisorUpdatedAt = new Date("2025-01-01T00:00:00.000Z")
  mockDeclarativePluginUpdatedAt = new Date("2025-01-01T00:00:00.000Z")
  mockMemoryPolicyUpdatedAt = updatedAt
  return computeConfigETag("tenant-1")
}

describe("computeConfigETag — workspace memory policy propagation", () => {
  test("saving a memory policy changes the config ETag, read inside the tenant transaction", async () => {
    const before = await memoryPolicyEtagFor(new Date("2025-06-01T00:00:00.000Z"))
    const after = await memoryPolicyEtagFor(new Date("2025-06-02T00:00:00.000Z"))
    expect(after).not.toBe(before)
    mockMemoryPolicyUpdatedAt = new Date("2025-01-01T00:00:00.000Z")
  })
})

describe("computeConfigETag — renaming a withheld skill", () => {
  test("renaming a skill to fix its name changes the config ETag", async () => {
    const before = await memoryPolicyEtagFor(new Date("2025-01-01T00:00:00.000Z"))
    mockManagedSkillUpdatedAt = new Date("2025-07-01T00:00:00.000Z")
    const after = await memoryPolicyEtagFor(new Date("2025-01-01T00:00:00.000Z"))
    expect(after).not.toBe(before)
    mockManagedSkillUpdatedAt = new Date("2025-01-01T00:00:00.000Z")
  })
})

async function packEtag(): Promise<string> {
  mockGatewayUrl = undefined
  mockAdvisorUpdatedAt = new Date("2025-01-01T00:00:00.000Z")
  mockDeclarativePluginUpdatedAt = new Date("2025-01-01T00:00:00.000Z")
  return computeConfigETag("tenant-1")
}

function resetPackMocks(): void {
  mockBundledPackSha = "a".repeat(64)
  mockThreatFeedsLicensed = true
  mockActiveThreatFeedSha = null
  mockThreatFeedLookupFails = false
}

describe("computeConfigETag — web category and threat feed packs", () => {
  test("activating a threat feed changes the ETag", async () => {
    resetPackMocks()
    const before = await packEtag()
    mockActiveThreatFeedSha = "1".repeat(64)
    const activated = await packEtag()
    mockActiveThreatFeedSha = "2".repeat(64)
    const replaced = await packEtag()

    expect(activated).not.toBe(before)
    expect(replaced).not.toBe(activated)
  })

  test("an unlicensed tenant's ETag ignores threat feed state", async () => {
    resetPackMocks()
    mockThreatFeedsLicensed = false
    const before = await packEtag()
    mockActiveThreatFeedSha = "1".repeat(64)

    expect(await packEtag()).toBe(before)
  })

  test("a new bundled category pack sha changes the ETag", async () => {
    resetPackMocks()
    const before = await packEtag()
    mockBundledPackSha = "b".repeat(64)

    expect(await packEtag()).not.toBe(before)
  })

  test("a precomputed pack set from the GET handler is used as given", async () => {
    resetPackMocks()
    mockActiveThreatFeedSha = "1".repeat(64)
    const resolved = await packEtag()
    const given = await computeConfigETag("tenant-1", {
      categoryPack: { version: "2026.09.29-1", sha256: "a".repeat(64) },
      threatFeedPack: { sha256: "1".repeat(64), entryCount: 3, updatedAt: "2026-09-29T00:00:00.000Z" },
    })

    expect(given).toBe(resolved)
  })

  test("the ETag fails when threat feed state cannot be read, like the config body", async () => {
    resetPackMocks()
    mockThreatFeedLookupFails = true

    await expect(packEtag()).rejects.toThrow("threat feed state unavailable")
  })

  test("the ETag fails when the licence cannot be read", async () => {
    resetPackMocks()
    mockThreatFeedsLicensed = new Error("licence store unavailable")

    await expect(packEtag()).rejects.toThrow("licence store unavailable")
  })
})

describe("computeConfigETag — session export and network settings", () => {
  test("saving the session export policy changes the ETag", async () => {
    resetPackMocks()
    const before = await memoryPolicyEtagFor(new Date("2025-01-01T00:00:00.000Z"))
    mockSessionExportPolicyUpdatedAt = new Date("2025-08-01T00:00:00.000Z")
    const after = await memoryPolicyEtagFor(new Date("2025-01-01T00:00:00.000Z"))
    mockSessionExportPolicyUpdatedAt = new Date("2025-01-01T00:00:00.000Z")
    expect(after).not.toBe(before)
  })

  test("saving the network proxy or trusted certificates changes the ETag", async () => {
    resetPackMocks()
    const before = await memoryPolicyEtagFor(new Date("2025-01-01T00:00:00.000Z"))
    mockNetworkProxyUpdatedAt = new Date("2025-08-01T00:00:00.000Z")
    const after = await memoryPolicyEtagFor(new Date("2025-01-01T00:00:00.000Z"))
    mockNetworkProxyUpdatedAt = new Date("2025-01-01T00:00:00.000Z")
    expect(after).not.toBe(before)
  })

  test("saving the log levels changes the ETag", async () => {
    resetPackMocks()
    const before = await memoryPolicyEtagFor(new Date("2025-01-01T00:00:00.000Z"))
    mockLoggingUpdatedAt = new Date("2025-08-01T00:00:00.000Z")
    const after = await memoryPolicyEtagFor(new Date("2025-01-01T00:00:00.000Z"))
    mockLoggingUpdatedAt = new Date("2025-01-01T00:00:00.000Z")
    expect(after).not.toBe(before)
  })

  test("saving the page previews switch changes the ETag", async () => {
    resetPackMocks()
    const before = await memoryPolicyEtagFor(new Date("2025-01-01T00:00:00.000Z"))
    mockDocumentSettingsUpdatedAt = new Date("2025-08-01T00:00:00.000Z")
    const after = await memoryPolicyEtagFor(new Date("2025-01-01T00:00:00.000Z"))
    mockDocumentSettingsUpdatedAt = new Date("2025-01-01T00:00:00.000Z")
    expect(after).not.toBe(before)
  })
})

const STRICT_GROUP: MockSandboxRow = {
  id: "5a000000-0000-4000-8000-000000000001",
  scope: "group",
  scopeId: "engineering",
  mode: "strict",
  allowNetwork: false,
  allowHosts: [],
  allowPaths: ["/repo"],
}

const WORKSPACE_HOST: MockSandboxRow = {
  id: "5a000000-0000-4000-8000-000000000002",
  scope: "hostname",
  scopeId: "build-01",
  mode: "workspace",
  allowNetwork: true,
  allowHosts: ["registry.example.com"],
  allowPaths: [],
}

async function sandboxEtag(rows: MockSandboxRow[], registrations: { userId: string; hostname: string }[] = []) {
  resetPackMocks()
  mockGatewayUrl = undefined
  mockAdvisorUpdatedAt = new Date("2025-01-01T00:00:00.000Z")
  mockDeclarativePluginUpdatedAt = new Date("2025-01-01T00:00:00.000Z")
  mockSandboxRows = rows
  mockRegistrations = registrations
  const etag = await computeConfigETag("tenant-1")
  mockSandboxRows = []
  mockRegistrations = []
  return etag
}

describe("computeConfigETag — sandbox policies", () => {
  test("creating a sandbox policy changes the ETag", async () => {
    const before = await sandboxEtag([])
    const after = await sandboxEtag([STRICT_GROUP])
    expect(after).not.toBe(before)
  })

  test("changing a sandbox policy in place changes the ETag, even with an unchanged timestamp", async () => {
    const before = await sandboxEtag([STRICT_GROUP])
    expect(await sandboxEtag([{ ...STRICT_GROUP, mode: "workspace" }])).not.toBe(before)
    expect(await sandboxEtag([{ ...STRICT_GROUP, allowNetwork: true }])).not.toBe(before)
    expect(await sandboxEtag([{ ...STRICT_GROUP, allowPaths: ["/repo", "/tmp"] }])).not.toBe(before)
    expect(await sandboxEtag([{ ...STRICT_GROUP, allowHosts: ["a.example.com"] }])).not.toBe(before)
    expect(await sandboxEtag([{ ...STRICT_GROUP, scopeId: "design" }])).not.toBe(before)
  })

  test("deleting a sandbox policy changes the ETag", async () => {
    const both = await sandboxEtag([STRICT_GROUP, WORKSPACE_HOST])
    const one = await sandboxEtag([STRICT_GROUP])
    const none = await sandboxEtag([])
    expect(one).not.toBe(both)
    expect(none).not.toBe(one)
  })

  test("an unchanged set of policies keeps the ETag stable whatever the row order", async () => {
    const first = await sandboxEtag([STRICT_GROUP, WORKSPACE_HOST])
    const reordered = await sandboxEtag([WORKSPACE_HOST, STRICT_GROUP])
    expect(reordered).toBe(first)
  })

  test("registering a device whose hostname a hostname policy names changes the ETag", async () => {
    const before = await sandboxEtag([WORKSPACE_HOST])
    const registered = await sandboxEtag([WORKSPACE_HOST], [{ userId: "u-1", hostname: "BUILD-01" }])
    const unrelated = await sandboxEtag([WORKSPACE_HOST], [{ userId: "u-1", hostname: "laptop-07" }])
    expect(registered).not.toBe(before)
    expect(unrelated).toBe(before)
  })

  test("the digest input is order independent and separates every field", () => {
    const one = buildSandboxPolicyDigestInput([STRICT_GROUP, WORKSPACE_HOST], [])
    const two = buildSandboxPolicyDigestInput([WORKSPACE_HOST, STRICT_GROUP], [])
    expect(two).toEqual(one)
    expect(buildSandboxPolicyDigestInput([], [])).toEqual([])
    expect(buildSandboxPolicyDigestInput([{ ...STRICT_GROUP, allowPaths: ["/a", "b"] }], [])).not.toEqual(
      buildSandboxPolicyDigestInput([{ ...STRICT_GROUP, allowPaths: ["/a,b"] }], []),
    )
  })

  test("the sandbox digest is appended as a discrete element only when supplied", () => {
    const base = buildConfigETagInput([1], "", 0, DIGEST)
    expect(buildConfigETagInput([1], "", 0, DIGEST, [], undefined, "", "", "")).toEqual(base)
    expect(buildConfigETagInput([1], "", 0, DIGEST, [], undefined, "", "", "abc")).toEqual([...base, "sandbox:abc"])
  })
})

function pgError(code: string): Error {
  return Object.assign(new Error(`postgres ${code}`), { code })
}

async function etagWithFailures(failures: Record<string, unknown>, rows: MockSandboxRow[] = []) {
  mockReadFailures = new Map(Object.entries(failures))
  try {
    return await sandboxEtag(rows)
  } finally {
    mockReadFailures = new Map()
  }
}

describe("computeConfigETag — a failed read never drops an ETag input", () => {
  for (const table of ["sandbox_policy", "session_export_policy", "network_proxy_settings"]) {
    test(`a ${table} read that fails for any reason but a missing table fails the ETag`, async () => {
      await expect(etagWithFailures({ [table]: pgError("57P01") }, [STRICT_GROUP])).rejects.toThrow("postgres 57P01")
      await expect(etagWithFailures({ [table]: new Error("connection reset") }, [STRICT_GROUP])).rejects.toThrow(
        "connection reset",
      )
    })

    test(`a ${table} read that names an undefined column fails the ETag instead of dropping the input`, async () => {
      await expect(etagWithFailures({ [table]: pgError("42703") }, [STRICT_GROUP])).rejects.toThrow("postgres 42703")
    })

    test(`a missing ${table} table counts as no rows`, async () => {
      const missing = await etagWithFailures({ [table]: { cause: pgError("42P01") } })
      expect(typeof missing).toBe("string")
    })
  }

  test("a missing sandbox policy table gives the ETag of no sandbox policies", async () => {
    expect(await etagWithFailures({ sandbox_policy: pgError("42P01") })).toBe(await sandboxEtag([]))
  })

  test("a failed device registration read for a hostname policy fails the ETag", async () => {
    mockReadFailures = new Map([["agent_registration", pgError("53300")]])
    try {
      await expect(sandboxEtag([WORKSPACE_HOST])).rejects.toThrow("postgres 53300")
    } finally {
      mockReadFailures = new Map()
    }
  })
})

afterAll(() => {
  mock.restore()
})
