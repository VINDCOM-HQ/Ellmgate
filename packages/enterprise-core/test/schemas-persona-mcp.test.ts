import { test, expect, describe } from "bun:test"
import { AgentPersona } from "@vindcom/platform-core/schemas/agent-persona"

const UUID_A = "a0000000-0000-1000-8000-000000000001"
const UUID_B = "b0000000-0000-1000-8000-000000000002"
const NOW = new Date().toISOString()

describe("AgentPersona", () => {
  describe("Info", () => {
    test("validates correct data", () => {
      const data = {
        id: UUID_A,
        tenantId: UUID_B,
        name: "Code Reviewer",
        description: "Expert code reviewer persona",
        mode: "primary" as const,
        prompt: "You are an expert code reviewer",
        color: "#FF5733",
        hidden: false,
        permission: {},
        enabled: true,
        createdAt: NOW,
        updatedAt: NOW,
      }
      expect(AgentPersona.Info.safeParse(data).success).toBe(true)
    })

    test("rejects missing name", () => {
      const data = {
        id: UUID_A,
        tenantId: UUID_B,
        mode: "primary" as const,
        prompt: "You are an expert",
        permission: {},
        createdAt: NOW,
        updatedAt: NOW,
      }
      expect(AgentPersona.Info.safeParse(data).success).toBe(false)
    })

    test("rejects invalid UUID", () => {
      const data = {
        id: "not-a-uuid",
        tenantId: UUID_B,
        name: "Test Persona",
        mode: "primary" as const,
        prompt: "Test prompt",
        permission: {},
        createdAt: NOW,
        updatedAt: NOW,
      }
      expect(AgentPersona.Info.safeParse(data).success).toBe(false)
    })

    test("rejects invalid color format", () => {
      const data = {
        id: UUID_A,
        tenantId: UUID_B,
        name: "Test Persona",
        mode: "primary" as const,
        prompt: "Test prompt",
        color: "red",
        permission: {},
        createdAt: NOW,
        updatedAt: NOW,
      }
      expect(AgentPersona.Info.safeParse(data).success).toBe(false)
    })

    test("defaults hidden to false and enabled to true", () => {
      const data = {
        id: UUID_A,
        tenantId: UUID_B,
        name: "Test Persona",
        mode: "primary" as const,
        prompt: "Test prompt",
        permission: {},
        createdAt: NOW,
        updatedAt: NOW,
      }
      const result = AgentPersona.Info.parse(data)
      expect(result.hidden).toBe(false)
      expect(result.enabled).toBe(true)
    })

    test("accepts all valid mode values", () => {
      const modes = ["primary", "subagent", "all"] as const
      modes.forEach((mode) => {
        const data = {
          id: UUID_A,
          tenantId: UUID_B,
          name: "Test",
          mode,
          prompt: "Test",
          permission: {},
          createdAt: NOW,
          updatedAt: NOW,
        }
        expect(AgentPersona.Info.safeParse(data).success).toBe(true)
      })
    })
  })

  describe("Create", () => {
    test("validates create shape", () => {
      const data = {
        name: "New Persona",
        mode: "subagent" as const,
        prompt: "You are helpful",
        color: "#00FF00",
        permission: { models: { gpt4: "allowed" } },
      }
      expect(AgentPersona.Create.safeParse(data).success).toBe(true)
    })

    test("defaults hidden to false and enabled to true", () => {
      const data = {
        name: "New Persona",
        mode: "primary" as const,
        prompt: "You are helpful",
      }
      const result = AgentPersona.Create.parse(data)
      expect(result.hidden).toBe(false)
      expect(result.enabled).toBe(true)
      expect(result.permission).toEqual({})
    })

    test("rejects invalid mode", () => {
      const data = {
        name: "New Persona",
        mode: "invalid",
        prompt: "Test",
      }
      expect(AgentPersona.Create.safeParse(data).success).toBe(false)
    })
  })

  describe("Update", () => {
    test("allows partial updates", () => {
      const data = {
        name: "Updated Name",
      }
      expect(AgentPersona.Update.safeParse(data).success).toBe(true)
    })

    test("validates color format when provided", () => {
      const data = {
        color: "not-hex",
      }
      expect(AgentPersona.Update.safeParse(data).success).toBe(false)
    })

    test("allows all fields to be updated", () => {
      const data = {
        name: "New Name",
        description: "New description",
        mode: "all" as const,
        prompt: "New prompt",
        color: "#AABBCC",
        hidden: true,
        permission: { tools: { shell: "denied" } },
        enabled: false,
      }
      expect(AgentPersona.Update.safeParse(data).success).toBe(true)
    })
  })

  describe("Managed", () => {
    test("validates managed shape", () => {
      const data = {
        name: "Managed Persona",
        mode: "primary" as const,
        prompt: "System prompt",
        color: "#112233",
        hidden: false,
        permission: {},
        managed: true as const,
      }
      expect(AgentPersona.Managed.safeParse(data).success).toBe(true)
    })

    test("requires managed to be true", () => {
      const data = {
        name: "Managed Persona",
        mode: "primary" as const,
        prompt: "System prompt",
        permission: {},
        managed: false,
      }
      expect(AgentPersona.Managed.safeParse(data).success).toBe(false)
    })
  })

  describe("toManaged()", () => {
    test("transforms Info to Managed", () => {
      const info: AgentPersona.Info = {
        id: UUID_A,
        tenantId: UUID_B,
        name: "Test Persona",
        description: "Test description",
        mode: "primary",
        prompt: "Test prompt",
        color: "#FF0000",
        hidden: false,
        permission: { models: { gpt4: "allowed" } },
        enabled: true,
        createdAt: NOW,
        updatedAt: NOW,
      }
      const managed = AgentPersona.toManaged(info)

      expect(managed.name).toBe(info.name)
      expect(managed.description).toBe(info.description)
      expect(managed.mode).toBe(info.mode)
      expect(managed.prompt).toBe(info.prompt)
      expect(managed.color).toBe(info.color)
      expect(managed.hidden).toBe(info.hidden)
      expect(managed.permission).toEqual(info.permission)
      expect(managed.managed).toBe(true)
      expect("id" in managed).toBe(false)
      expect("tenantId" in managed).toBe(false)
      expect("createdAt" in managed).toBe(false)
    })

    test("handles optional fields", () => {
      const info: AgentPersona.Info = {
        id: UUID_A,
        tenantId: UUID_B,
        name: "Minimal",
        mode: "subagent",
        prompt: "Test",
        hidden: false,
        permission: {},
        enabled: true,
        createdAt: NOW,
        updatedAt: NOW,
      }
      const managed = AgentPersona.toManaged(info)

      expect(managed.description).toBeUndefined()
      expect(managed.color).toBeUndefined()
    })
  })

  describe("Permission schema with nested objects", () => {
    test("validates simple string permissions", () => {
      const permission = { models: "all" }
      expect(AgentPersona.Permission.safeParse(permission).success).toBe(true)
    })

    test("validates nested object permissions", () => {
      const permission = {
        models: { gpt4: "allowed", claude: "denied" },
        tools: { shell: "allowed" },
      }
      expect(AgentPersona.Permission.safeParse(permission).success).toBe(true)
    })

    test("defaults to empty object", () => {
      const result = AgentPersona.Permission.parse(undefined)
      expect(result).toEqual({})
    })
  })
})

describe("ManagedMcpServer", () => {
  const { ManagedMcpServer } =
    require("@vindcom/platform-core/schemas/mcp-server") as typeof import("@vindcom/platform-core/schemas/mcp-server")

  describe("Info", () => {
    test("parses valid MCP server info", () => {
      const data = {
        id: UUID_A,
        tenantId: UUID_B,
        name: "github",
        description: "GitHub MCP server",
        type: "remote",
        command: ["npx", "@modelcontextprotocol/server-github"],
        args: ["--verbose"],
        env: { GITHUB_TOKEN: "ghp_test" },
        enabled: true,
        createdAt: NOW,
        updatedAt: NOW,
      }
      const result = ManagedMcpServer.Info.safeParse(data)
      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data.name).toBe("github")
        expect(result.data.type).toBe("remote")
        expect(result.data.command).toEqual(["npx", "@modelcontextprotocol/server-github"])
      }
    })

    test("rejects empty name", () => {
      const data = {
        id: UUID_A,
        tenantId: UUID_B,
        name: "",
        type: "remote",
        command: [],
        args: [],
        env: {},
        enabled: true,
        createdAt: NOW,
        updatedAt: NOW,
      }
      expect(ManagedMcpServer.Info.safeParse(data).success).toBe(false)
    })

    test("rejects invalid type", () => {
      const data = {
        id: UUID_A,
        tenantId: UUID_B,
        name: "test",
        type: "invalid",
        command: [],
        args: [],
        env: {},
        enabled: true,
        createdAt: NOW,
        updatedAt: NOW,
      }
      expect(ManagedMcpServer.Info.safeParse(data).success).toBe(false)
    })

    test("accepts remote type with URL", () => {
      const data = {
        id: UUID_A,
        tenantId: UUID_B,
        name: "remote",
        type: "remote",
        command: [],
        args: [],
        env: {},
        url: "https://mcp.example.com/v1",
        enabled: true,
        createdAt: NOW,
        updatedAt: NOW,
      }
      const result = ManagedMcpServer.Info.safeParse(data)
      expect(result.success).toBe(true)
    })
  })

  describe("Create", () => {
    test("parses minimal create payload", () => {
      const result = ManagedMcpServer.Create.safeParse({ name: "test" })
      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data.type).toBe("remote")
        expect(result.data.command).toEqual([])
        expect(result.data.args).toEqual([])
        expect(result.data.env).toEqual({})
        expect(result.data.enabled).toBe(true)
      }
    })

    test("rejects missing name", () => {
      expect(ManagedMcpServer.Create.safeParse({}).success).toBe(false)
    })
  })

  describe("Update", () => {
    test("accepts partial update", () => {
      const result = ManagedMcpServer.Update.safeParse({ enabled: false })
      expect(result.success).toBe(true)
    })

    test("accepts empty update", () => {
      const result = ManagedMcpServer.Update.safeParse({})
      expect(result.success).toBe(true)
    })
  })

  describe("Managed", () => {
    test("parses the managed wire shape: id, name, type and no secret material", () => {
      const data = {
        id: UUID_A,
        name: "github",
        type: "remote",
      }
      const result = ManagedMcpServer.Managed.safeParse(data)
      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data.id).toBe(UUID_A)
        expect((result.data as Record<string, unknown>).secrets).toBeUndefined()
        expect((result.data as Record<string, unknown>).hasSecrets).toBeUndefined()
        expect((result.data as Record<string, unknown>).hasHeaders).toBeUndefined()
      }
    })

    test("accepts URL for remote type", () => {
      const data = {
        id: UUID_A,
        name: "remote",
        type: "remote",
        url: "https://example.com/mcp",
      }
      const result = ManagedMcpServer.Managed.safeParse(data)
      expect(result.success).toBe(true)
    })

    test("rejects the decommissioned local and sse transports", () => {
      const base = {
        id: UUID_A,
        name: "remote",
        url: "https://example.com/mcp",
      }
      expect(ManagedMcpServer.Managed.safeParse({ ...base, type: "sse" }).success).toBe(false)
      expect(ManagedMcpServer.Managed.safeParse({ ...base, type: "local" }).success).toBe(false)
    })
  })

  describe("toManaged", () => {
    test("converts Info to Managed shape", () => {
      const info: ManagedMcpServer.Info = {
        id: UUID_A,
        tenantId: UUID_B,
        name: "test-server",
        type: "remote",
        command: ["node", "server.js"],
        args: ["--port", "3000"],
        env: { API_KEY: "secret" },
        enabled: true,
        createdAt: NOW,
        updatedAt: NOW,
      }
      const managed = ManagedMcpServer.toManaged(info)
      expect(managed.name).toBe("test-server")
      expect(managed.type).toBe("remote")
      expect(managed.id).toBe(UUID_A)
      expect("command" in managed).toBe(false)
      expect("args" in managed).toBe(false)
      expect("env" in managed).toBe(false)
      expect("tenantId" in managed).toBe(false)
      expect("createdAt" in managed).toBe(false)
    })

    test("includes URL when present", () => {
      const info: ManagedMcpServer.Info = {
        id: UUID_A,
        tenantId: UUID_B,
        name: "remote",
        type: "remote",
        command: [],
        args: [],
        env: {},
        url: "https://mcp.example.com",
        enabled: true,
        createdAt: NOW,
        updatedAt: NOW,
      }
      const managed = ManagedMcpServer.toManaged(info)
      expect(managed.url).toBe("https://mcp.example.com")
    })

    test("omits URL when not present", () => {
      const info: ManagedMcpServer.Info = {
        id: UUID_A,
        tenantId: UUID_B,
        name: "local-only",
        type: "remote",
        command: ["test"],
        args: [],
        env: {},
        enabled: true,
        createdAt: NOW,
        updatedAt: NOW,
      }
      const managed = ManagedMcpServer.toManaged(info)
      expect(managed.url).toBeUndefined()
    })

    test("strips secrets/headers entirely, with no presence marker either", () => {
      const info: ManagedMcpServer.Info = {
        id: UUID_A,
        tenantId: UUID_B,
        name: "with-secrets",
        type: "remote",
        command: ["npx", "server"],
        args: [],
        env: { LOG_LEVEL: "debug" },
        secrets: { GITHUB_TOKEN: "ghp_abc123" },
        headers: { Authorization: "Bearer tok" },
        enabled: true,
        createdAt: NOW,
        updatedAt: NOW,
      }
      const managed = ManagedMcpServer.toManaged(info)
      expect((managed as Record<string, unknown>).secrets).toBeUndefined()
      expect((managed as Record<string, unknown>).headers).toBeUndefined()
      expect((managed as Record<string, unknown>).hasSecrets).toBeUndefined()
      expect((managed as Record<string, unknown>).hasHeaders).toBeUndefined()
      expect((managed as Record<string, unknown>).env).toBeUndefined()
      expect(JSON.stringify(managed)).not.toContain("ghp_abc123")
      expect(JSON.stringify(managed)).not.toContain("Bearer tok")
    })
  })

  describe("secrets and headers fields", () => {
    test("secrets defaults to empty object in Info", () => {
      const data = {
        id: UUID_A,
        tenantId: UUID_B,
        name: "bare",
        type: "remote",
        command: [],
        args: [],
        env: {},
        enabled: true,
        createdAt: NOW,
        updatedAt: NOW,
      }
      const result = ManagedMcpServer.Info.safeParse(data)
      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data.secrets).toEqual({})
        expect(result.data.headers).toEqual({})
      }
    })

    test("Create accepts secrets and headers", () => {
      const result = ManagedMcpServer.Create.safeParse({
        name: "with-creds",
        secrets: { TOKEN: "abc" },
        headers: { "X-Api-Key": "key123" },
      })
      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data.secrets).toEqual({ TOKEN: "abc" })
        expect(result.data.headers).toEqual({ "X-Api-Key": "key123" })
      }
    })

    test("Update accepts partial secrets and headers", () => {
      const result = ManagedMcpServer.Update.safeParse({
        secrets: { NEW_SECRET: "val" },
      })
      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data.secrets).toEqual({ NEW_SECRET: "val" })
      }
    })

    test("Managed never carries secret material or a presence marker for it", () => {
      const data = {
        id: UUID_A,
        name: "github",
        type: "remote",
      }
      const result = ManagedMcpServer.Managed.safeParse(data)
      expect(result.success).toBe(true)
      if (result.success) {
        expect((result.data as Record<string, unknown>).secrets).toBeUndefined()
        expect((result.data as Record<string, unknown>).headers).toBeUndefined()
        expect((result.data as Record<string, unknown>).hasSecrets).toBeUndefined()
        expect((result.data as Record<string, unknown>).hasHeaders).toBeUndefined()
      }
    })
  })
})
