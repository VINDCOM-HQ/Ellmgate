import { test, expect, describe } from "bun:test"
import { ConfigTransform } from "@vindcom/platform-core/config/config-transform"

const UUID_A = "a0000000-0000-1000-8000-000000000001"
const UUID_B = "b0000000-0000-1000-8000-000000000002"
const NOW = new Date().toISOString()

describe("ManagedConfigList", () => {
  const { ManagedConfigList } =
    require("@vindcom/platform-core/schemas/managed-config-list") as typeof import("@vindcom/platform-core/schemas/managed-config-list")

  describe("Info", () => {
    test("parses valid config list entry", () => {
      const data = {
        id: UUID_A,
        tenantId: UUID_B,
        configKey: "instructions",
        entries: ["Follow coding standards"],
        createdAt: NOW,
        updatedAt: NOW,
      }
      const result = ManagedConfigList.Info.safeParse(data)
      expect(result.success).toBe(true)
    })

    test("rejects invalid config key", () => {
      const data = {
        id: UUID_A,
        tenantId: UUID_B,
        configKey: "invalid",
        entries: [],
        createdAt: NOW,
        updatedAt: NOW,
      }
      expect(ManagedConfigList.Info.safeParse(data).success).toBe(false)
    })

    test("accepts all valid config keys", () => {
      for (const key of ["instructions"]) {
        const data = { id: UUID_A, tenantId: UUID_B, configKey: key, entries: [], createdAt: NOW, updatedAt: NOW }
        expect(ManagedConfigList.Info.safeParse(data).success).toBe(true)
      }
    })

    test("rejects 'plugin' as config key", () => {
      const data = { id: UUID_A, tenantId: UUID_B, configKey: "plugin", entries: [], createdAt: NOW, updatedAt: NOW }
      expect(ManagedConfigList.Info.safeParse(data).success).toBe(false)
    })
  })

  describe("Upsert", () => {
    test("parses valid upsert body", () => {
      const result = ManagedConfigList.Upsert.safeParse({ configKey: "instructions", entries: ["Rule 1"] })
      expect(result.success).toBe(true)
    })

    test("rejects missing config key", () => {
      expect(ManagedConfigList.Upsert.safeParse({ entries: [] }).success).toBe(false)
    })
  })

  describe("Entry schemas", () => {
    test("InstructionEntries accepts string array", () => {
      const result = ManagedConfigList.InstructionEntries.safeParse(["Follow coding standards"])
      expect(result.success).toBe(true)
    })
  })

  describe("validateEntries", () => {
    test("validates instructions entries correctly", () => {
      const ok = ManagedConfigList.validateEntries("instructions", ["Rule 1"])
      expect(ok.success).toBe(true)
    })
  })

  describe("toManaged", () => {
    test("converts instructions entries", () => {
      const result = ManagedConfigList.toManaged("instructions", ["rule1"])
      expect(result).toEqual(["rule1"])
    })
  })
})

describe("ManagedCommand", () => {
  const { ManagedCommand } =
    require("@vindcom/platform-core/schemas/managed-command") as typeof import("@vindcom/platform-core/schemas/managed-command")

  describe("Info", () => {
    test("parses valid command info", () => {
      const data = {
        id: UUID_A,
        tenantId: UUID_B,
        name: "review",
        template: "Review the code for $ARGUMENTS",
        description: "Code review command",
        agent: "code-reviewer",
        model: "claude-sonnet-4-5-20250929",
        subtask: true,
        createdAt: NOW,
        updatedAt: NOW,
      }
      const result = ManagedCommand.Info.safeParse(data)
      expect(result.success).toBe(true)
    })

    test("rejects empty name", () => {
      const data = { id: UUID_A, tenantId: UUID_B, name: "", template: "test", createdAt: NOW, updatedAt: NOW }
      expect(ManagedCommand.Info.safeParse(data).success).toBe(false)
    })

    test("rejects empty template", () => {
      const data = { id: UUID_A, tenantId: UUID_B, name: "test", template: "", createdAt: NOW, updatedAt: NOW }
      expect(ManagedCommand.Info.safeParse(data).success).toBe(false)
    })
  })

  describe("Create", () => {
    test("parses minimal create payload", () => {
      const result = ManagedCommand.Create.safeParse({ name: "test", template: "Do $ARGUMENTS" })
      expect(result.success).toBe(true)
    })

    test("rejects missing template", () => {
      expect(ManagedCommand.Create.safeParse({ name: "test" }).success).toBe(false)
    })

    test("accepts all optional fields", () => {
      const result = ManagedCommand.Create.safeParse({
        name: "full",
        template: "Do stuff",
        description: "Desc",
        agent: "my-agent",
        model: "claude-sonnet",
        subtask: true,
      })
      expect(result.success).toBe(true)
    })
  })

  describe("toManaged", () => {
    test("converts full info to managed shape", () => {
      const info: ManagedCommand.Info = {
        id: UUID_A,
        tenantId: UUID_B,
        name: "review",
        template: "Review $ARGUMENTS",
        description: "Code review",
        agent: "reviewer",
        model: "claude-sonnet",
        subtask: true,
        createdAt: NOW,
        updatedAt: NOW,
      }
      const { name, config } = ManagedCommand.toManaged(info)
      expect(name).toBe("review")
      expect(config.template).toBe("Review $ARGUMENTS")
      expect(config.description).toBe("Code review")
      expect(config.agent).toBe("reviewer")
      expect(config.model).toBe("claude-sonnet")
      expect(config.subtask).toBe(true)
    })

    test("omits undefined optional fields", () => {
      const info: ManagedCommand.Info = {
        id: UUID_A,
        tenantId: UUID_B,
        name: "simple",
        template: "Do things",
        createdAt: NOW,
        updatedAt: NOW,
      }
      const { config } = ManagedCommand.toManaged(info)
      expect(config.template).toBe("Do things")
      expect(config.description).toBeUndefined()
      expect(config.agent).toBeUndefined()
      expect(config.model).toBeUndefined()
      expect(config.subtask).toBeUndefined()
    })
  })
})

describe("ManagedSkill", () => {
  const { ManagedSkill } =
    require("@vindcom/platform-core/schemas/managed-skill") as typeof import("@vindcom/platform-core/schemas/managed-skill")

  describe("Info", () => {
    test("parses valid skill info", () => {
      const data = {
        id: UUID_A,
        tenantId: UUID_B,
        name: "code-review",
        description: "Reviews code for quality",
        content: "Review the code in $FILE for quality issues.",
        disabled: false,
        createdAt: NOW,
        updatedAt: NOW,
      }
      const result = ManagedSkill.Info.safeParse(data)
      expect(result.success).toBe(true)
    })

    test("rejects empty name", () => {
      const data = {
        id: UUID_A,
        tenantId: UUID_B,
        name: "",
        description: "Desc",
        content: "Body",
        createdAt: NOW,
        updatedAt: NOW,
      }
      expect(ManagedSkill.Info.safeParse(data).success).toBe(false)
    })

    test("rejects invalid name characters (slashes, dots, spaces)", () => {
      const invalidNames = ["my skill", "skill.md", "path/skill", "skill\\dir", "skill..name"]
      for (const name of invalidNames) {
        const data = {
          id: UUID_A,
          tenantId: UUID_B,
          name,
          description: "Desc",
          content: "Body",
          createdAt: NOW,
          updatedAt: NOW,
        }
        expect(ManagedSkill.Info.safeParse(data).success).toBe(false)
      }
    })

    test("rejects content over 100KB", () => {
      const bigContent = "x".repeat(102401)
      const data = {
        id: UUID_A,
        tenantId: UUID_B,
        name: "big",
        description: "Desc",
        content: bigContent,
        createdAt: NOW,
        updatedAt: NOW,
      }
      expect(ManagedSkill.Info.safeParse(data).success).toBe(false)
    })
  })

  describe("Create", () => {
    test("parses minimal create payload", () => {
      const result = ManagedSkill.Create.safeParse({ name: "my-skill", description: "A skill", content: "Do stuff" })
      expect(result.success).toBe(true)
    })

    test("defaults disabled to false", () => {
      const result = ManagedSkill.Create.safeParse({ name: "my-skill", description: "A skill", content: "Do stuff" })
      expect(result.success).toBe(true)
      if (result.success) expect(result.data.disabled).toBe(false)
    })
  })

  describe("Update", () => {
    test("accepts partial update (content only)", () => {
      const result = ManagedSkill.Update.safeParse({ content: "Updated content" })
      expect(result.success).toBe(true)
    })
  })

  describe("toManaged", () => {
    test("converts info to managed shape with correct fields", () => {
      const info: ManagedSkill.Info = {
        id: UUID_A,
        tenantId: UUID_B,
        name: "review",
        description: "Code review skill",
        content: "Review the code carefully.",
        disabled: false,
        createdAt: NOW,
        updatedAt: NOW,
      }
      const managed = ManagedSkill.toManaged(info)
      expect(managed.name).toBe("review")
      expect(managed.description).toBe("Code review skill")
      expect(managed.content).toBe("Review the code carefully.")
      expect("id" in managed).toBe(false)
      expect("tenantId" in managed).toBe(false)
    })
  })

  describe("toSkillMd", () => {
    test("reconstructs SKILL.md with frontmatter and body", () => {
      const managed: ManagedSkill.Managed = {
        name: "deploy",
        description: "Deployment helper",
        content: "Deploy the application to production.",
      }
      const md = ManagedSkill.toSkillMd(managed)
      expect(md).toContain("---")
      expect(md).toContain('name: "deploy"')
      expect(md).toContain('description: "Deployment helper"')
      expect(md).toContain("Deploy the application to production.")
    })
  })
})

describe("MemoryConfig", () => {
  const { MemoryConfig } =
    require("@vindcom/platform-core/schemas/memory-config") as typeof import("@vindcom/platform-core/schemas/memory-config")

  describe("Info", () => {
    test("parses valid memory config info", () => {
      const data = {
        id: UUID_A,
        tenantId: UUID_B,
        autoCompaction: true,
        outputPruning: true,
        compactionThresholdPercent: 80,
        compactionModel: { providerId: "anthropic", modelId: "claude-haiku-4-5" },
        localSessionRetentionDays: 30,
        gatewaySessionRetentionDays: null,
        createdAt: NOW,
        updatedAt: NOW,
      }
      expect(MemoryConfig.Info.safeParse(data).success).toBe(true)
    })

    test("rejects invalid UUID", () => {
      expect(MemoryConfig.Info.safeParse({ id: "bad", tenantId: UUID_B, createdAt: NOW, updatedAt: NOW }).success).toBe(
        false,
      )
    })

    test("applies defaults for optional fields", () => {
      const result = MemoryConfig.Info.parse({ id: UUID_A, tenantId: UUID_B, createdAt: NOW, updatedAt: NOW })
      expect(result.autoCompaction).toBe(true)
      expect(result.outputPruning).toBe(true)
      expect(result.compactionThresholdPercent).toBeNull()
      expect(result.compactionModel).toBeNull()
      expect(result.localSessionRetentionDays).toBeNull()
      expect(result.gatewaySessionRetentionDays).toBeNull()
      expect(result.personalisationEnabled).toBe(false)
    })
  })

  describe("Update", () => {
    test("parses partial and empty updates", () => {
      expect(MemoryConfig.Update.safeParse({ autoCompaction: false }).success).toBe(true)
      expect(MemoryConfig.Update.safeParse({}).success).toBe(true)
    })

    test("accepts the threshold range 50 to 95 and null", () => {
      for (const value of [50, 75, 95, null]) {
        expect(MemoryConfig.Update.safeParse({ compactionThresholdPercent: value }).success).toBe(true)
      }
      for (const value of [49, 96, 80.5]) {
        expect(MemoryConfig.Update.safeParse({ compactionThresholdPercent: value }).success).toBe(false)
      }
    })

    test("accepts retention from 1 to 3650 days and null", () => {
      for (const value of [1, 3650, null]) {
        expect(MemoryConfig.Update.safeParse({ localSessionRetentionDays: value }).success).toBe(true)
        expect(MemoryConfig.Update.safeParse({ gatewaySessionRetentionDays: value }).success).toBe(true)
      }
      for (const value of [0, 3651, -1]) {
        expect(MemoryConfig.Update.safeParse({ localSessionRetentionDays: value }).success).toBe(false)
      }
    })

    test("requires both halves of the compaction model", () => {
      expect(MemoryConfig.Update.safeParse({ compactionModel: { providerId: "a", modelId: "b" } }).success).toBe(true)
      expect(MemoryConfig.Update.safeParse({ compactionModel: { providerId: "a" } }).success).toBe(false)
      expect(MemoryConfig.Update.safeParse({ compactionModel: null }).success).toBe(true)
    })

    test("strips retired keys instead of storing them", () => {
      const result = MemoryConfig.Update.parse({ customSystemPrompt: "x", instructionFilePolicy: "deny" })
      expect(result).toEqual({})
    })
  })

  describe("Managed", () => {
    test("parses the agent shape with defaults", () => {
      expect(MemoryConfig.Managed.parse({})).toEqual({
        autoCompaction: true,
        outputPruning: true,
        compactionThresholdPercent: null,
        compactionModel: null,
        localSessionRetentionDays: null,
      })
    })
  })

  describe("toManaged", () => {
    test("keeps only the agent fields", () => {
      const info: MemoryConfig.Info = MemoryConfig.Info.parse({
        id: UUID_A,
        tenantId: UUID_B,
        autoCompaction: false,
        outputPruning: false,
        compactionThresholdPercent: 60,
        compactionModel: { providerId: "anthropic", modelId: "claude-haiku-4-5" },
        localSessionRetentionDays: 14,
        gatewaySessionRetentionDays: 90,
        personalisationEnabled: true,
        createdAt: NOW,
        updatedAt: NOW,
      })
      expect(MemoryConfig.toManaged(info)).toEqual({
        autoCompaction: false,
        outputPruning: false,
        compactionThresholdPercent: 60,
        compactionModel: { providerId: "anthropic", modelId: "claude-haiku-4-5" },
        localSessionRetentionDays: 14,
      })
      expect(MemoryConfig.toContextPolicy(info)).toEqual({
        autoCompaction: false,
        compactionThresholdPercent: 60,
        compactionModel: { providerId: "anthropic", modelId: "claude-haiku-4-5" },
        gatewaySessionRetentionDays: 90,
      })
    })
  })
})

describe("ConfigTransform.normalizeProviderId", () => {
  test("maps AWS Bedrock aliases to amazon-bedrock", () => {
    expect(ConfigTransform.normalizeProviderId("AWS Bedrock")).toBe("amazon-bedrock")
    expect(ConfigTransform.normalizeProviderId("aws-bedrock")).toBe("amazon-bedrock")
    expect(ConfigTransform.normalizeProviderId("Bedrock")).toBe("amazon-bedrock")
    expect(ConfigTransform.normalizeProviderId("BEDROCK")).toBe("amazon-bedrock")
  })

  test("maps Azure aliases to azure", () => {
    expect(ConfigTransform.normalizeProviderId("Azure Foundry")).toBe("azure")
    expect(ConfigTransform.normalizeProviderId("azure-foundry")).toBe("azure")
    expect(ConfigTransform.normalizeProviderId("Azure AI Foundry")).toBe("azure")
    expect(ConfigTransform.normalizeProviderId("azure-ai-foundry")).toBe("azure")
    expect(ConfigTransform.normalizeProviderId("Azure OpenAI")).toBe("azure")
    expect(ConfigTransform.normalizeProviderId("azure-openai")).toBe("azure")
  })

  test("maps Google aliases correctly", () => {
    expect(ConfigTransform.normalizeProviderId("Google AI")).toBe("google")
    expect(ConfigTransform.normalizeProviderId("Google Vertex")).toBe("google-vertex")
    expect(ConfigTransform.normalizeProviderId("Vertex")).toBe("google-vertex")
    expect(ConfigTransform.normalizeProviderId("Vertex AI")).toBe("google-vertex")
  })

  test("passes through already-correct IDs unchanged", () => {
    expect(ConfigTransform.normalizeProviderId("anthropic")).toBe("anthropic")
    expect(ConfigTransform.normalizeProviderId("openai")).toBe("openai")
    expect(ConfigTransform.normalizeProviderId("amazon-bedrock")).toBe("amazon-bedrock")
    expect(ConfigTransform.normalizeProviderId("azure")).toBe("azure")
    expect(ConfigTransform.normalizeProviderId("google")).toBe("google")
    expect(ConfigTransform.normalizeProviderId("xai")).toBe("xai")
  })

  test("lowercases unknown provider IDs", () => {
    expect(ConfigTransform.normalizeProviderId("CustomProvider")).toBe("customprovider")
    expect(ConfigTransform.normalizeProviderId("MY-PROVIDER")).toBe("my-provider")
  })

  test("trims whitespace from provider IDs", () => {
    expect(ConfigTransform.normalizeProviderId("  AWS Bedrock  ")).toBe("amazon-bedrock")
    expect(ConfigTransform.normalizeProviderId(" anthropic ")).toBe("anthropic")
  })
})
