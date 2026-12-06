import { test, expect, describe } from "bun:test"
import { Tenant } from "@vindcom/platform-core/schemas/tenant"
import { Role } from "@vindcom/platform-core/schemas/role"
import { Policy } from "@vindcom/platform-core/schemas/policy"
import { LlmConfig } from "@vindcom/platform-core/schemas/llm-config"
import {
  inferModelTypeFromModelId,
  isAgentChatModelType,
  resolveModelType,
} from "@vindcom/platform-core/schemas/llm-config"

const UUID_A = "a0000000-0000-1000-8000-000000000001"
const UUID_B = "b0000000-0000-1000-8000-000000000002"
const UUID_C = "c0000000-0000-1000-8000-000000000003"
const UUID_D = "d0000000-0000-1000-8000-000000000004"
const NOW = new Date().toISOString()

function makeRole(overrides: Partial<Role.Info> = {}): Role.Info {
  return {
    id: UUID_A,
    tenantId: UUID_B,
    name: "Developer",
    entraGroupIds: [UUID_C],
    permissions: { tools: {}, filePatterns: [], models: [] },
    isSystem: false,
    priority: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  }
}

function makePolicy(overrides: Partial<Policy.Info> = {}): Policy.Info {
  return {
    id: UUID_A,
    tenantId: UUID_B,
    name: "Default Policy",
    type: "tool",
    rules: [{ permission: "shell", pattern: "*", action: "allow" }],
    roleIds: [],
    userIds: [],
    priority: 0,
    enabled: true,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  }
}

function makeLlmConfig(overrides: Partial<LlmConfig.Info> = {}): LlmConfig.Info {
  return {
    id: UUID_A,
    tenantId: UUID_B,
    providerId: "openai",
    modelId: "gpt-4o",
    modelType: "llm",
    enabled: true,
    providerConfig: { extraHeaders: {} },
    allowedRoleIds: [],
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  }
}

describe("Tenant", () => {
  test("validates correct Info data", () => {
    const data = {
      id: UUID_A,
      name: "ACME Corp",
      slug: "acme-corp",
      entraDirectoryId: UUID_B,
      idpDirectoryId: UUID_B,
      enabled: true,
      createdAt: NOW,
      updatedAt: NOW,
    }
    const result = Tenant.Info.safeParse(data)
    expect(result.success).toBe(true)
  })

  test("rejects invalid slug (uppercase)", () => {
    const data = {
      id: UUID_A,
      name: "ACME",
      slug: "ACME",
      entraDirectoryId: UUID_B,
      idpDirectoryId: UUID_B,
      createdAt: NOW,
      updatedAt: NOW,
    }
    expect(Tenant.Info.safeParse(data).success).toBe(false)
  })

  test("rejects slug with spaces", () => {
    const data = {
      id: UUID_A,
      name: "ACME",
      slug: "acme corp",
      entraDirectoryId: UUID_B,
      idpDirectoryId: UUID_B,
      createdAt: NOW,
      updatedAt: NOW,
    }
    expect(Tenant.Info.safeParse(data).success).toBe(false)
  })

  test("defaults enabled to true", () => {
    const data = {
      id: UUID_A,
      name: "ACME",
      slug: "acme",
      entraDirectoryId: UUID_B,
      idpDirectoryId: UUID_B,
      createdAt: NOW,
      updatedAt: NOW,
    }
    const result = Tenant.Info.parse(data)
    expect(result.enabled).toBe(true)
  })

  test("Create picks correct fields", () => {
    const result = Tenant.Create.safeParse({
      name: "ACME",
      slug: "acme",
      entraDirectoryId: UUID_B,
    })
    expect(result.success).toBe(true)
  })

  test("Update allows partial updates", () => {
    const result = Tenant.Update.safeParse({ name: "New Name" })
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.slug).toBeUndefined()
    }
  })

  test("defaults configTtlHours to 72", () => {
    const data = {
      id: UUID_A,
      name: "ACME",
      slug: "acme",
      entraDirectoryId: UUID_B,
      idpDirectoryId: UUID_B,
      createdAt: NOW,
      updatedAt: NOW,
    }
    const result = Tenant.Info.parse(data)
    expect(result.configTtlHours).toBe(72)
  })

  test("accepts valid configTtlHours", () => {
    const data = {
      id: UUID_A,
      name: "ACME",
      slug: "acme",
      entraDirectoryId: UUID_B,
      idpDirectoryId: UUID_B,
      configTtlHours: 168,
      createdAt: NOW,
      updatedAt: NOW,
    }
    const result = Tenant.Info.parse(data)
    expect(result.configTtlHours).toBe(168)
  })

  test("tenant info carries no shared signing or derivation key", () => {
    const data = {
      id: UUID_A,
      name: "ACME",
      slug: "acme",
      entraDirectoryId: UUID_B,
      idpDirectoryId: UUID_B,
      configSigningKey: "a".repeat(64),
      credentialKey: "b".repeat(64),
      hostnameKey: "c".repeat(64),
      createdAt: NOW,
      updatedAt: NOW,
    }
    const result = Tenant.Info.parse(data) as Record<string, unknown>
    expect("configSigningKey" in result).toBe(false)
    expect("credentialKey" in result).toBe(false)
    expect("hostnameKey" in result).toBe(false)
  })

  test("accepts the published config signing public key", () => {
    const configSigningPublicKey = {
      kid: "k1_i0AcqmKP3IJDfwws",
      publicKey: "7oyJqESFKdRpNQ3gCWCgbcP_MYvjjSZ3agiUTuSy6kU",
    }
    const result = Tenant.Info.parse({
      id: UUID_A,
      name: "ACME",
      slug: "acme",
      entraDirectoryId: UUID_B,
      idpDirectoryId: UUID_B,
      configSigningPublicKey,
      createdAt: NOW,
      updatedAt: NOW,
    })
    expect(result.configSigningPublicKey).toEqual(configSigningPublicKey)
    expect(
      Tenant.Info.safeParse({
        id: UUID_A,
        name: "ACME",
        slug: "acme",
        entraDirectoryId: UUID_B,
        idpDirectoryId: UUID_B,
        configSigningPublicKey: { kid: "bad", publicKey: "short" },
        createdAt: NOW,
        updatedAt: NOW,
      }).success,
    ).toBe(false)
  })

  test("strips raw configSigningSecret from tenant contract", () => {
    const data = {
      id: UUID_A,
      name: "ACME",
      slug: "acme",
      entraDirectoryId: UUID_B,
      idpDirectoryId: UUID_B,
      configSigningSecret: "x".repeat(64),
      createdAt: NOW,
      updatedAt: NOW,
    } as Record<string, unknown>
    const result = Tenant.Info.parse(data) as Record<string, unknown>
    expect("configSigningSecret" in result).toBe(false)
  })

  test("rejects configTtlHours below 1", () => {
    const data = {
      id: UUID_A,
      name: "ACME",
      slug: "acme",
      entraDirectoryId: UUID_B,
      idpDirectoryId: UUID_B,
      configTtlHours: 0,
      createdAt: NOW,
      updatedAt: NOW,
    }
    expect(Tenant.Info.safeParse(data).success).toBe(false)
  })

  test("rejects configTtlHours above 8760", () => {
    const data = {
      id: UUID_A,
      name: "ACME",
      slug: "acme",
      entraDirectoryId: UUID_B,
      idpDirectoryId: UUID_B,
      configTtlHours: 9000,
      createdAt: NOW,
      updatedAt: NOW,
    }
    expect(Tenant.Info.safeParse(data).success).toBe(false)
  })
})

describe("Role", () => {
  test("validates correct Info data", () => {
    const role = makeRole()
    expect(Role.Info.safeParse(role).success).toBe(true)
  })

  test("Permission defaults tools to empty", () => {
    const result = Role.Permission.parse({})
    expect(result.tools).toEqual({})
    expect(result.filePatterns).toEqual([])
    expect(result.models).toEqual([])
  })

  test("Permission accepts action enum values", () => {
    const result = Role.Permission.safeParse({
      tools: { bash: "allow", read: "deny", write: "ask" },
    })
    expect(result.success).toBe(true)
  })

  test("Permission rejects invalid action", () => {
    const result = Role.Permission.safeParse({
      tools: { bash: "invalid" },
    })
    expect(result.success).toBe(false)
  })

  test("Permission validates filePatterns", () => {
    const result = Role.Permission.safeParse({
      filePatterns: [{ pattern: "*.secret", action: "deny" }],
    })
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.filePatterns).toHaveLength(1)
    }
  })

  describe("resolveFromGroups()", () => {
    const roleA = makeRole({ id: UUID_A, name: "Developer", entraGroupIds: [UUID_C], priority: 10 })
    const roleB = makeRole({ id: UUID_B, name: "Admin", entraGroupIds: [UUID_D], priority: 5 })
    const roleC = makeRole({ id: UUID_C, name: "Viewer", entraGroupIds: [UUID_C, UUID_D], priority: 1 })

    test("returns roles matching user groups", () => {
      const matched = Role.resolveFromGroups([roleA, roleB], [UUID_C])
      expect(matched).toHaveLength(1)
      expect(matched[0].name).toBe("Developer")
    })

    test("returns empty array for no matching groups", () => {
      const matched = Role.resolveFromGroups([roleA, roleB], ["ffffffff-ffff-ffff-ffff-ffffffffffff"])
      expect(matched).toEqual([])
    })

    test("sorts results by priority ascending", () => {
      const matched = Role.resolveFromGroups([roleA, roleB, roleC], [UUID_C, UUID_D])
      expect(matched).toHaveLength(3)
      expect(matched[0].name).toBe("Viewer")
      expect(matched[1].name).toBe("Admin")
      expect(matched[2].name).toBe("Developer")
    })

    test("does not mutate the input array", () => {
      const input = [roleA, roleB, roleC]
      const copy = [...input]
      Role.resolveFromGroups(input, [UUID_C, UUID_D])
      expect(input).toEqual(copy)
    })
  })
})

describe("Policy", () => {
  test("validates correct Info data", () => {
    const policy = makePolicy()
    expect(Policy.Info.safeParse(policy).success).toBe(true)
  })

  test("Rule validates action enum", () => {
    for (const action of ["allow", "deny", "ask"] as const) {
      expect(Policy.Rule.safeParse({ permission: "shell", pattern: "*", action }).success).toBe(true)
    }
  })

  test("Rule rejects invalid action", () => {
    expect(Policy.Rule.safeParse({ permission: "shell", pattern: "*", action: "maybe" }).success).toBe(false)
  })

  test("Type accepts all valid types", () => {
    for (const t of ["tool", "file", "directory", "model", "custom"]) {
      expect(Policy.Type.safeParse(t).success).toBe(true)
    }
  })

  describe("toRuleset()", () => {
    test("merges enabled policies sorted by priority", () => {
      const low = makePolicy({
        id: UUID_A,
        priority: 10,
        rules: [{ permission: "shell", pattern: "*", action: "deny" }],
      })
      const high = makePolicy({
        id: UUID_B,
        priority: 1,
        rules: [{ permission: "read", pattern: "*.md", action: "allow" }],
      })
      const ruleset = Policy.toRuleset([low, high])
      expect(ruleset).toHaveLength(2)
      expect(ruleset[0].permission).toBe("read")
      expect(ruleset[1].permission).toBe("shell")
    })

    test("filters out disabled policies", () => {
      const enabled = makePolicy({ id: UUID_A, enabled: true })
      const disabled = makePolicy({ id: UUID_B, enabled: false })
      const ruleset = Policy.toRuleset([enabled, disabled])
      expect(ruleset).toHaveLength(1)
    })

    test("preserves rule order within same policy", () => {
      const policy = makePolicy({
        rules: [
          { permission: "a", pattern: "*", action: "allow" },
          { permission: "b", pattern: "*", action: "deny" },
          { permission: "c", pattern: "*", action: "ask" },
        ],
      })
      const ruleset = Policy.toRuleset([policy])
      expect(ruleset.map((r) => r.permission)).toEqual(["a", "b", "c"])
    })

    test("returns empty array when all policies disabled", () => {
      expect(Policy.toRuleset([makePolicy({ enabled: false })])).toEqual([])
    })

    test("does not mutate the input array", () => {
      const policies = [makePolicy({ id: UUID_A, priority: 2 }), makePolicy({ id: UUID_B, priority: 1 })]
      const copy = [...policies]
      Policy.toRuleset(policies)
      expect(policies).toEqual(copy)
    })
  })
})

describe("ModelType", () => {
  test("infers embedding models from model ids", () => {
    expect(inferModelTypeFromModelId("text-embedding-3-small")).toBe("embedding")
    expect(inferModelTypeFromModelId("nomic-embed-text")).toBe("embedding")
  })

  test("infers reranker and moderation models", () => {
    expect(inferModelTypeFromModelId("cohere-rerank-v3")).toBe("reranker")
    expect(inferModelTypeFromModelId("omni-moderation-latest")).toBe("moderation")
  })

  test("defaults unknown model ids to llm", () => {
    expect(inferModelTypeFromModelId("gpt-4o")).toBe("llm")
    expect(inferModelTypeFromModelId("claude-sonnet-4")).toBe("llm")
  })

  test("resolves stored model type with fallback inference", () => {
    expect(resolveModelType("embedding", "gpt-4o")).toBe("embedding")
    expect(resolveModelType(null, "text-embedding-3-small")).toBe("embedding")
  })

  test("identifies agent chat model types", () => {
    expect(isAgentChatModelType("llm")).toBe(true)
    expect(isAgentChatModelType("embedding")).toBe(false)
  })
})

describe("LlmConfig", () => {
  test("validates correct data", () => {
    const config = makeLlmConfig()
    expect(LlmConfig.Info.safeParse(config).success).toBe(true)
  })

  test("defaults modelType to llm", () => {
    const { modelType: _, ...data } = makeLlmConfig()
    const result = LlmConfig.Info.parse(data)
    expect(result.modelType).toBe("llm")
  })

  test("defaults enabled to true", () => {
    const { enabled: _, ...data } = makeLlmConfig()
    const result = LlmConfig.Info.parse(data)
    expect(result.enabled).toBe(true)
  })

  test("defaults allowedRoleIds to empty array", () => {
    const { allowedRoleIds: _, ...data } = makeLlmConfig()
    const result = LlmConfig.Info.parse(data)
    expect(result.allowedRoleIds).toEqual([])
  })

  test("ProviderConfig rejects invalid baseURL", () => {
    expect(LlmConfig.ProviderConfig.safeParse({ baseURL: "not-a-url" }).success).toBe(false)
  })

  test("ProviderConfig defaults extraHeaders to empty object", () => {
    const result = LlmConfig.ProviderConfig.parse({})
    expect(result.extraHeaders).toEqual({})
  })

  describe("forRoles()", () => {
    const configAll = makeLlmConfig({ id: UUID_A, modelId: "gpt-4o", allowedRoleIds: [] })
    const configForC = makeLlmConfig({ id: UUID_B, modelId: "claude-sonnet", allowedRoleIds: [UUID_C] })
    const configForD = makeLlmConfig({ id: UUID_C, modelId: "gemini-pro", allowedRoleIds: [UUID_D] })
    const configDisabled = makeLlmConfig({ id: UUID_D, modelId: "disabled", enabled: false, allowedRoleIds: [] })

    test("filters enabled configs for role", () => {
      const result = LlmConfig.forRoles([configAll, configForC, configForD], [UUID_C])
      expect(result).toHaveLength(2)
      expect(result.map((c) => c.modelId)).toContain("gpt-4o")
      expect(result.map((c) => c.modelId)).toContain("claude-sonnet")
    })

    test("excludes disabled configs", () => {
      const result = LlmConfig.forRoles([configAll, configDisabled], [UUID_C])
      expect(result).toHaveLength(1)
    })

    test("returns empty when no roles match", () => {
      expect(LlmConfig.forRoles([configForD], [UUID_C])).toEqual([])
    })
  })

  describe("groupByProvider()", () => {
    test("groups configs by provider ID", () => {
      const openai1 = makeLlmConfig({ id: UUID_A, providerId: "openai", modelId: "gpt-4o" })
      const openai2 = makeLlmConfig({ id: UUID_B, providerId: "openai", modelId: "gpt-4o-mini" })
      const anthropic = makeLlmConfig({ id: UUID_C, providerId: "anthropic", modelId: "claude-sonnet" })

      const grouped = LlmConfig.groupByProvider([openai1, openai2, anthropic])
      expect(Object.keys(grouped)).toHaveLength(2)
      expect(grouped["openai"].whitelist).toEqual(["gpt-4o", "gpt-4o-mini"])
      expect(grouped["anthropic"].whitelist).toEqual(["claude-sonnet"])
    })

    test("passes through providerConfig including apiKey", () => {
      const config = makeLlmConfig({
        id: UUID_A,
        providerId: "anthropic",
        modelId: "claude-sonnet",
        providerConfig: { apiKey: "sk-ant-test123", extraHeaders: {} },
      })
      const grouped = LlmConfig.groupByProvider([config])
      expect(grouped["anthropic"].options.apiKey).toBe("sk-ant-test123")
    })

    test("returns empty object for empty input", () => {
      expect(LlmConfig.groupByProvider([])).toEqual({})
    })

    test("merges apiKey from a later model into the provider options", () => {
      const noKey = makeLlmConfig({
        id: UUID_A,
        providerId: "anthropic",
        modelId: "claude-haiku",
        providerConfig: { extraHeaders: {} },
      })
      const withKey = makeLlmConfig({
        id: UUID_B,
        providerId: "anthropic",
        modelId: "claude-sonnet",
        providerConfig: { apiKey: "sk-ant-merged", extraHeaders: {} },
      })

      const grouped = LlmConfig.groupByProvider([noKey, withKey])
      expect(grouped["anthropic"].whitelist).toEqual(["claude-haiku", "claude-sonnet"])
      expect(grouped["anthropic"].options.apiKey).toBe("sk-ant-merged")
    })

    test("first apiKey wins when multiple models have different keys", () => {
      const first = makeLlmConfig({
        id: UUID_A,
        providerId: "openai",
        modelId: "gpt-4o",
        providerConfig: { apiKey: "sk-first", extraHeaders: {} },
      })
      const second = makeLlmConfig({
        id: UUID_B,
        providerId: "openai",
        modelId: "gpt-4o-mini",
        providerConfig: { apiKey: "sk-second", extraHeaders: {} },
      })

      const grouped = LlmConfig.groupByProvider([first, second])
      expect(grouped["openai"].options.apiKey).toBe("sk-first")
    })

    test("merges extraHeaders from multiple models", () => {
      const m1 = makeLlmConfig({
        id: UUID_A,
        providerId: "openai",
        modelId: "gpt-4o",
        providerConfig: { extraHeaders: { "X-Org": "acme" } },
      })
      const m2 = makeLlmConfig({
        id: UUID_B,
        providerId: "openai",
        modelId: "gpt-4o-mini",
        providerConfig: { extraHeaders: { "X-Team": "eng" } },
      })

      const grouped = LlmConfig.groupByProvider([m1, m2])
      expect(grouped["openai"].options.extraHeaders).toEqual({ "X-Org": "acme", "X-Team": "eng" })
    })
  })

  describe("ProviderConfig apiKey", () => {
    test("accepts apiKey field", () => {
      const result = LlmConfig.ProviderConfig.safeParse({ apiKey: "sk-test-key" })
      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data.apiKey).toBe("sk-test-key")
      }
    })

    test("apiKey is optional", () => {
      const result = LlmConfig.ProviderConfig.parse({})
      expect(result.apiKey).toBeUndefined()
    })
  })

  describe("maskApiKey()", () => {
    test("masks long API keys showing first 3 and last 4 chars", () => {
      expect(LlmConfig.maskApiKey("sk-ant-api03-abcdefghijk")).toBe("sk-...hijk")
    })

    test("masks short keys as ***", () => {
      expect(LlmConfig.maskApiKey("short")).toBe("***")
      expect(LlmConfig.maskApiKey("12345678")).toBe("***")
    })

    test("masks keys with exactly 9 chars", () => {
      expect(LlmConfig.maskApiKey("123456789")).toBe("123...6789")
    })
  })

  describe("maskProviderConfig()", () => {
    test("removes apiKey entirely and reports its presence", () => {
      const config = { apiKey: "sk-ant-api03-abcdefghijk", baseURL: "https://api.example.com" }
      const masked = LlmConfig.maskProviderConfig(config)
      expect(masked.apiKey).toBeUndefined()
      expect(JSON.stringify(masked)).not.toContain("abcdefghijk")
      expect(masked.hasApiKey).toBe(true)
      expect(masked.baseURL).toBe("https://api.example.com")
    })

    test("reports hasApiKey false when no apiKey", () => {
      const config = { baseURL: "https://api.example.com" }
      const masked = LlmConfig.maskProviderConfig(config)
      expect(masked.apiKey).toBeUndefined()
      expect(masked.hasApiKey).toBe(false)
      expect(masked.baseURL).toBe("https://api.example.com")
    })

    test("treats a non-string apiKey as no key", () => {
      const config = { apiKey: 123 } as unknown as Record<string, unknown>
      const masked = LlmConfig.maskProviderConfig(config)
      expect(masked.apiKey).toBeUndefined()
      expect(masked.hasApiKey).toBe(false)
    })

    test("redacts secret-bearing extra headers", () => {
      const config = { extraHeaders: { Authorization: "Bearer sk-secret-token", "X-Trace": "on" } }
      const masked = LlmConfig.maskProviderConfig(config)
      expect(JSON.stringify(masked)).not.toContain("sk-secret-token")
      expect((masked.extraHeaders as Record<string, string>).Authorization).toBe("[redacted]")
      expect((masked.extraHeaders as Record<string, string>)["X-Trace"]).toBe("[redacted]")
    })

    test("does not mutate the original config", () => {
      const config = { apiKey: "sk-ant-api03-abcdefghijk" }
      const original = { ...config }
      LlmConfig.maskProviderConfig(config)
      expect(config).toEqual(original)
    })
  })
})
