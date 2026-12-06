import { test, expect, describe } from "bun:test"
import { z } from "zod"
import {
  UUID_A,
  UUID_B,
  UUID_C,
  makeValidToken,
  AuthContext,
  validateAuth,
  jsonResponse,
  parseJson,
  type FakeRow,
} from "./helpers/integration-fakes"

describe("Personas API integration", () => {
  const createPersonaSchema = z.object({
    name: z.string().min(1).max(128),
    description: z.string().max(1024).optional(),
    mode: z.enum(["primary", "subagent", "all"]).default("subagent"),
    prompt: z.string().min(1),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    hidden: z.boolean().default(false),
    permission: z.record(z.string(), z.union([z.string(), z.record(z.string(), z.string())])).default({}),
    enabled: z.boolean().default(true),
  })

  const updatePersonaSchema = z
    .object({
      name: z.string().min(1).max(128),
      description: z.string().max(1024).optional(),
      mode: z.enum(["primary", "subagent", "all"]),
      prompt: z.string().min(1),
      color: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/)
        .optional(),
      hidden: z.boolean(),
      permission: z.record(z.string(), z.union([z.string(), z.record(z.string(), z.string())])),
      enabled: z.boolean(),
    })
    .partial()

  function createPersonasHandlers() {
    const store: Record<string, FakeRow> = {}
    let counter = 0

    return {
      GET: (auth: AuthContext) => {
        const personas = Object.values(store).filter((p: FakeRow) => p.tenantId === auth.tenantId)
        return jsonResponse({ data: personas })
      },
      GET_BY_ID: (auth: AuthContext, id: string) => {
        const persona = store[id]
        if (!persona || persona.tenantId !== auth.tenantId) {
          return jsonResponse({ error: "Persona not found" }, { status: 404 })
        }
        return jsonResponse({ data: persona })
      },
      POST: (auth: AuthContext, rawBody: unknown) => {
        const parsed = createPersonaSchema.safeParse(rawBody)
        if (!parsed.success) return jsonResponse({ error: "Validation failed" }, { status: 400 })
        const body = parsed.data
        const id = `persona-${++counter}`
        const persona = {
          id,
          tenantId: auth.tenantId,
          ...body,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }
        store[id] = persona
        return jsonResponse({ data: persona }, { status: 201 })
      },
      PUT: (auth: AuthContext, id: string, rawBody: unknown) => {
        const persona = store[id]
        if (!persona || persona.tenantId !== auth.tenantId) {
          return jsonResponse({ error: "Persona not found" }, { status: 404 })
        }
        const parsed = updatePersonaSchema.safeParse(rawBody)
        if (!parsed.success) return jsonResponse({ error: "Validation failed" }, { status: 400 })
        const updated = { ...persona, ...parsed.data, updatedAt: new Date().toISOString() }
        store[id] = updated
        return jsonResponse({ data: updated })
      },
      DELETE: (auth: AuthContext, id: string) => {
        const persona = store[id]
        if (!persona || persona.tenantId !== auth.tenantId) {
          return jsonResponse({ error: "Persona not found" }, { status: 404 })
        }
        delete store[id]
        return jsonResponse({ success: true })
      },
    }
  }

  function getAuth(): AuthContext {
    return validateAuth(`Bearer ${makeValidToken()}`, UUID_A, UUID_B)!
  }

  test("POST /api/v1/personas creates persona with valid data", async () => {
    const h = createPersonasHandlers()
    const auth = getAuth()
    const res = h.POST(auth, {
      name: "orchestrator",
      prompt: "You are the main orchestrator agent.",
      mode: "primary",
      color: "#FF5733",
    })
    expect(res.status).toBe(201)
    const body = await parseJson(res)
    expect(body.data.name).toBe("orchestrator")
    expect(body.data.prompt).toBe("You are the main orchestrator agent.")
    expect(body.data.mode).toBe("primary")
    expect(body.data.color).toBe("#FF5733")
    expect(body.data.enabled).toBe(true)
    expect(body.data.hidden).toBe(false)
    expect(body.data.permission).toEqual({})
  })

  test("POST /api/v1/personas rejects missing required fields", async () => {
    const h = createPersonasHandlers()
    const auth = getAuth()

    const noName = h.POST(auth, { prompt: "Some prompt" })
    expect(noName.status).toBe(400)

    const noPrompt = h.POST(auth, { name: "test" })
    expect(noPrompt.status).toBe(400)
  })

  test("POST /api/v1/personas rejects invalid color format", async () => {
    const h = createPersonasHandlers()
    const auth = getAuth()
    const res = h.POST(auth, { name: "bad-color", prompt: "Test.", color: "not-a-color" })
    expect(res.status).toBe(400)
  })

  test("GET /api/v1/personas lists personas filtered by tenant", async () => {
    const h = createPersonasHandlers()
    const auth = getAuth()
    h.POST(auth, { name: "agent-a", prompt: "Prompt A." })
    h.POST(auth, { name: "agent-b", prompt: "Prompt B." })

    const res = h.GET(auth)
    expect(res.status).toBe(200)
    const body = await parseJson(res)
    expect(body.data).toHaveLength(2)
  })

  test("GET /api/v1/personas/:id returns single persona", async () => {
    const h = createPersonasHandlers()
    const auth = getAuth()
    const createRes = h.POST(auth, { name: "lookup-me", prompt: "Find me." })
    const created = await parseJson(createRes)

    const res = h.GET_BY_ID(auth, created.data.id)
    expect(res.status).toBe(200)
    const body = await parseJson(res)
    expect(body.data.name).toBe("lookup-me")
  })

  test("GET /api/v1/personas/:id returns 404 for unknown id", async () => {
    const h = createPersonasHandlers()
    const auth = getAuth()
    const res = h.GET_BY_ID(auth, "persona-nonexistent")
    expect(res.status).toBe(404)
  })

  test("PUT /api/v1/personas/:id updates persona fields", async () => {
    const h = createPersonasHandlers()
    const auth = getAuth()
    const createRes = h.POST(auth, { name: "original", prompt: "Original prompt." })
    const created = await parseJson(createRes)

    const res = h.PUT(auth, created.data.id, { name: "renamed", prompt: "Updated prompt." })
    expect(res.status).toBe(200)
    const body = await parseJson(res)
    expect(body.data.name).toBe("renamed")
    expect(body.data.prompt).toBe("Updated prompt.")
  })

  test("PUT /api/v1/personas/:id rejects invalid color format", async () => {
    const h = createPersonasHandlers()
    const auth = getAuth()
    const createRes = h.POST(auth, { name: "color-test", prompt: "Test." })
    const created = await parseJson(createRes)

    const res = h.PUT(auth, created.data.id, { color: "rgb(255,0,0)" })
    expect(res.status).toBe(400)
  })

  test("DELETE /api/v1/personas/:id removes persona", async () => {
    const h = createPersonasHandlers()
    const auth = getAuth()
    const createRes = h.POST(auth, { name: "delete-me", prompt: "Delete me." })
    const created = await parseJson(createRes)

    const deleteRes = h.DELETE(auth, created.data.id)
    expect(deleteRes.status).toBe(200)
    const deleteBody = await parseJson(deleteRes)
    expect(deleteBody.success).toBe(true)

    const getRes = h.GET_BY_ID(auth, created.data.id)
    expect(getRes.status).toBe(404)
  })

  test("DELETE /api/v1/personas/:id returns 404 for unknown id", async () => {
    const h = createPersonasHandlers()
    const auth = getAuth()
    const res = h.DELETE(auth, "persona-nonexistent")
    expect(res.status).toBe(404)
  })

  test("POST /api/v1/personas creates persona with permissions", async () => {
    const h = createPersonasHandlers()
    const auth = getAuth()
    const permission = {
      shell: "deny",
      edit: { "*.env": "deny", "*": "allow" },
    }
    const res = h.POST(auth, {
      name: "restricted",
      prompt: "Restricted agent.",
      mode: "subagent",
      permission,
    })
    expect(res.status).toBe(201)
    const body = await parseJson(res)
    expect(body.data.permission).toEqual(permission)
  })
})

describe("Bootstrap RBAC integration", () => {
  interface BootstrapPolicy {
    id: string
    tenantId: string
    name: string
    type: string
    rules: { permission: string; pattern: string; action: string }[]
    roleIds: string[]
    enabled: boolean
    priority: number
  }

  interface BootstrapModel {
    id: string
    tenantId: string
    providerId: string
    modelId: string
    enabled: boolean
    allowedRoleIds: string[]
    providerConfig: Record<string, unknown>
  }

  interface BootstrapRole {
    id: string
    tenantId: string
    name: string
    entraGroupIds: string[]
  }

  function createBootstrapRbacHandler(options: {
    roles: BootstrapRole[]
    policies: BootstrapPolicy[]
    models: BootstrapModel[]
    toolPermissions?: { toolId: string; pattern: string; action: string }[]
  }) {
    return {
      GET: (auth: AuthContext) => {
        const userGroups = new Set(auth.roles)
        const matchedRoles =
          userGroups.size > 0
            ? options.roles.filter(
                (r) => r.entraGroupIds.length === 0 || r.entraGroupIds.some((g) => userGroups.has(g)),
              )
            : options.roles

        const matchedRoleIds = matchedRoles.map((r) => r.id)

        const legacyToolPerms = (options.toolPermissions ?? []).map((tp) => ({
          permission: tp.toolId,
          pattern: tp.pattern,
          action: tp.action as "allow" | "deny" | "ask",
        }))

        const applicablePolicies = options.policies
          .filter((p) => p.enabled)
          .filter((p) => {
            const pRoleIds = p.roleIds ?? []
            return pRoleIds.length === 0 || pRoleIds.some((rid) => matchedRoleIds.includes(rid))
          })
          .sort((a, b) => a.priority - b.priority)

        const policyRules = applicablePolicies.flatMap((p) =>
          p.rules.map((r) => ({
            permission: r.permission,
            pattern: r.pattern,
            action: r.action as "allow" | "deny" | "ask",
          })),
        )

        const configToolPermissions = [...legacyToolPerms, ...policyRules]

        const enabledModels = options.models.filter((m) => {
          if (!m.enabled) return false
          const provConfig = m.providerConfig ?? {}
          if (!provConfig.apiKey) return false
          const allowed = m.allowedRoleIds ?? []
          if (allowed.length === 0) return true
          return allowed.some((rid) => matchedRoleIds.includes(rid))
        })

        const approvedModels = enabledModels.map((m) => ({
          providerId: m.providerId,
          modelId: m.modelId,
          providerConfig: m.providerConfig,
        }))

        return jsonResponse({
          user: {
            roles: matchedRoles.map((r) => ({ id: r.id, name: r.name })),
          },
          config: {
            toolPermissions: configToolPermissions,
            approvedModels,
          },
        })
      },
    }
  }

  function getAuth(groups: string[] = ["group-1"]): AuthContext {
    return validateAuth(`Bearer ${makeValidToken({ groups })}`, UUID_A, UUID_B)!
  }

  test("merges legacy tool permissions with policy rules", async () => {
    const h = createBootstrapRbacHandler({
      roles: [{ id: UUID_C, tenantId: UUID_A, name: "Admin", entraGroupIds: ["group-1"] }],
      policies: [
        {
          id: "p1",
          tenantId: UUID_A,
          name: "Shell Deny",
          type: "tool",
          rules: [{ permission: "shell", pattern: "rm *", action: "deny" }],
          roleIds: [],
          enabled: true,
          priority: 0,
        },
      ],
      models: [],
      toolPermissions: [{ toolId: "file_read", pattern: "*", action: "allow" }],
    })

    const auth = getAuth()
    const res = h.GET(auth)
    const body = await parseJson(res)

    expect(body.config.toolPermissions).toHaveLength(2)
    expect(body.config.toolPermissions[0].permission).toBe("file_read")
    expect(body.config.toolPermissions[1].permission).toBe("shell")
    expect(body.config.toolPermissions[1].action).toBe("deny")
  })

  test("filters disabled policies from bootstrap", async () => {
    const h = createBootstrapRbacHandler({
      roles: [{ id: UUID_C, tenantId: UUID_A, name: "Admin", entraGroupIds: ["group-1"] }],
      policies: [
        {
          id: "p1",
          tenantId: UUID_A,
          name: "Enabled",
          type: "tool",
          rules: [{ permission: "shell", pattern: "*", action: "allow" }],
          roleIds: [],
          enabled: true,
          priority: 0,
        },
        {
          id: "p2",
          tenantId: UUID_A,
          name: "Disabled",
          type: "tool",
          rules: [{ permission: "shell", pattern: "*", action: "deny" }],
          roleIds: [],
          enabled: false,
          priority: 0,
        },
      ],
      models: [],
    })

    const auth = getAuth()
    const res = h.GET(auth)
    const body = await parseJson(res)

    expect(body.config.toolPermissions).toHaveLength(1)
    expect(body.config.toolPermissions[0].action).toBe("allow")
  })

  test("scopes policies by user's matched roles", async () => {
    const adminRoleId = "a0000000-0000-1000-8000-aaaaaaaaaaaa"
    const devRoleId = "b0000000-0000-1000-8000-bbbbbbbbbbbb"

    const h = createBootstrapRbacHandler({
      roles: [
        { id: adminRoleId, tenantId: UUID_A, name: "Admin", entraGroupIds: ["admin-group"] },
        { id: devRoleId, tenantId: UUID_A, name: "Developer", entraGroupIds: ["dev-group"] },
      ],
      policies: [
        {
          id: "p1",
          tenantId: UUID_A,
          name: "Admin Only",
          type: "tool",
          rules: [{ permission: "deploy", pattern: "*", action: "allow" }],
          roleIds: [adminRoleId],
          enabled: true,
          priority: 0,
        },
        {
          id: "p2",
          tenantId: UUID_A,
          name: "Dev Only",
          type: "tool",
          rules: [{ permission: "shell", pattern: "*", action: "allow" }],
          roleIds: [devRoleId],
          enabled: true,
          priority: 0,
        },
      ],
      models: [],
    })

    const devAuth = getAuth(["dev-group"])
    const devRes = h.GET(devAuth)
    const devBody = await parseJson(devRes)

    expect(devBody.config.toolPermissions).toHaveLength(1)
    expect(devBody.config.toolPermissions[0].permission).toBe("shell")
  })

  test("policies with empty roleIds apply to all users", async () => {
    const h = createBootstrapRbacHandler({
      roles: [{ id: UUID_C, tenantId: UUID_A, name: "User", entraGroupIds: ["group-1"] }],
      policies: [
        {
          id: "p1",
          tenantId: UUID_A,
          name: "Global",
          type: "tool",
          rules: [{ permission: "file_read", pattern: "*", action: "allow" }],
          roleIds: [],
          enabled: true,
          priority: 0,
        },
      ],
      models: [],
    })

    const auth = getAuth()
    const res = h.GET(auth)
    const body = await parseJson(res)

    expect(body.config.toolPermissions).toHaveLength(1)
    expect(body.config.toolPermissions[0].permission).toBe("file_read")
  })

  test("sorts policies by priority before merging", async () => {
    const h = createBootstrapRbacHandler({
      roles: [{ id: UUID_C, tenantId: UUID_A, name: "Admin", entraGroupIds: ["group-1"] }],
      policies: [
        {
          id: "p1",
          tenantId: UUID_A,
          name: "High Priority",
          type: "tool",
          rules: [{ permission: "shell", pattern: "*", action: "deny" }],
          roleIds: [],
          enabled: true,
          priority: 10,
        },
        {
          id: "p2",
          tenantId: UUID_A,
          name: "Low Priority",
          type: "tool",
          rules: [{ permission: "file_read", pattern: "*", action: "allow" }],
          roleIds: [],
          enabled: true,
          priority: 1,
        },
      ],
      models: [],
    })

    const auth = getAuth()
    const res = h.GET(auth)
    const body = await parseJson(res)

    expect(body.config.toolPermissions[0].permission).toBe("file_read")
    expect(body.config.toolPermissions[1].permission).toBe("shell")
  })

  test("enforces model RBAC via allowedRoleIds", async () => {
    const adminRoleId = "a0000000-0000-1000-8000-aaaaaaaaaaaa"
    const devRoleId = "b0000000-0000-1000-8000-bbbbbbbbbbbb"

    const h = createBootstrapRbacHandler({
      roles: [
        { id: adminRoleId, tenantId: UUID_A, name: "Admin", entraGroupIds: ["admin-group"] },
        { id: devRoleId, tenantId: UUID_A, name: "Developer", entraGroupIds: ["dev-group"] },
      ],
      policies: [],
      models: [
        {
          id: "m1",
          tenantId: UUID_A,
          providerId: "anthropic",
          modelId: "claude-opus",
          enabled: true,
          allowedRoleIds: [adminRoleId],
          providerConfig: { apiKey: "sk-ant-1" },
        },
        {
          id: "m2",
          tenantId: UUID_A,
          providerId: "anthropic",
          modelId: "claude-sonnet",
          enabled: true,
          allowedRoleIds: [],
          providerConfig: { apiKey: "sk-ant-2" },
        },
        {
          id: "m3",
          tenantId: UUID_A,
          providerId: "openai",
          modelId: "gpt-4o",
          enabled: true,
          allowedRoleIds: [devRoleId],
          providerConfig: { apiKey: "sk-oai-1" },
        },
      ],
    })

    const devAuth = getAuth(["dev-group"])
    const devRes = h.GET(devAuth)
    const devBody = await parseJson(devRes)

    expect(devBody.config.approvedModels).toHaveLength(2)
    const modelIds = devBody.config.approvedModels.map((m: { modelId: string }) => m.modelId)
    expect(modelIds).toContain("claude-sonnet")
    expect(modelIds).toContain("gpt-4o")
    expect(modelIds).not.toContain("claude-opus")
  })

  test("models with empty allowedRoleIds are available to all", async () => {
    const h = createBootstrapRbacHandler({
      roles: [{ id: UUID_C, tenantId: UUID_A, name: "User", entraGroupIds: ["group-1"] }],
      policies: [],
      models: [
        {
          id: "m1",
          tenantId: UUID_A,
          providerId: "anthropic",
          modelId: "claude-sonnet",
          enabled: true,
          allowedRoleIds: [],
          providerConfig: { apiKey: "sk-ant-test" },
        },
      ],
    })

    const auth = getAuth()
    const res = h.GET(auth)
    const body = await parseJson(res)

    expect(body.config.approvedModels).toHaveLength(1)
    expect(body.config.approvedModels[0].modelId).toBe("claude-sonnet")
  })

  test("disabled models are excluded regardless of role match", async () => {
    const h = createBootstrapRbacHandler({
      roles: [{ id: UUID_C, tenantId: UUID_A, name: "Admin", entraGroupIds: ["group-1"] }],
      policies: [],
      models: [
        {
          id: "m1",
          tenantId: UUID_A,
          providerId: "anthropic",
          modelId: "claude-opus",
          enabled: false,
          allowedRoleIds: [],
          providerConfig: { apiKey: "sk-ant-1" },
        },
        {
          id: "m2",
          tenantId: UUID_A,
          providerId: "anthropic",
          modelId: "claude-sonnet",
          enabled: true,
          allowedRoleIds: [],
          providerConfig: { apiKey: "sk-ant-2" },
        },
      ],
    })

    const auth = getAuth()
    const res = h.GET(auth)
    const body = await parseJson(res)

    expect(body.config.approvedModels).toHaveLength(1)
    expect(body.config.approvedModels[0].modelId).toBe("claude-sonnet")
  })

  test("models without API key are excluded from bootstrap", async () => {
    const h = createBootstrapRbacHandler({
      roles: [{ id: UUID_C, tenantId: UUID_A, name: "Admin", entraGroupIds: ["group-1"] }],
      policies: [],
      models: [
        {
          id: "m1",
          tenantId: UUID_A,
          providerId: "anthropic",
          modelId: "claude-sonnet",
          enabled: true,
          allowedRoleIds: [],
          providerConfig: { apiKey: "sk-ant-test" },
        },
        {
          id: "m2",
          tenantId: UUID_A,
          providerId: "anthropic",
          modelId: "claude-opus",
          enabled: true,
          allowedRoleIds: [],
          providerConfig: {},
        },
        {
          id: "m3",
          tenantId: UUID_A,
          providerId: "anthropic",
          modelId: "claude-haiku",
          enabled: true,
          allowedRoleIds: [],
          providerConfig: { apiKey: "" },
        },
      ],
    })

    const auth = getAuth()
    const res = h.GET(auth)
    const body = await parseJson(res)

    expect(body.config.approvedModels).toHaveLength(1)
    expect(body.config.approvedModels[0].modelId).toBe("claude-sonnet")
  })

  test("each model must have its own API key to appear in bootstrap", async () => {
    const h = createBootstrapRbacHandler({
      roles: [{ id: UUID_C, tenantId: UUID_A, name: "Admin", entraGroupIds: ["group-1"] }],
      policies: [],
      models: [
        {
          id: "m1",
          tenantId: UUID_A,
          providerId: "anthropic",
          modelId: "claude-sonnet",
          enabled: true,
          allowedRoleIds: [],
          providerConfig: { apiKey: "sk-ant-key-1" },
        },
        {
          id: "m2",
          tenantId: UUID_A,
          providerId: "anthropic",
          modelId: "claude-opus",
          enabled: true,
          allowedRoleIds: [],
          providerConfig: { apiKey: "sk-ant-key-2" },
        },
        {
          id: "m3",
          tenantId: UUID_A,
          providerId: "openai",
          modelId: "gpt-4o",
          enabled: true,
          allowedRoleIds: [],
          providerConfig: {},
        },
      ],
    })

    const auth = getAuth()
    const res = h.GET(auth)
    const body = await parseJson(res)

    expect(body.config.approvedModels).toHaveLength(2)
    const modelIds = body.config.approvedModels.map((m: { modelId: string }) => m.modelId)
    expect(modelIds).toContain("claude-sonnet")
    expect(modelIds).toContain("claude-opus")
    expect(modelIds).not.toContain("gpt-4o")
  })

  test("no models returned when none have API keys", async () => {
    const h = createBootstrapRbacHandler({
      roles: [{ id: UUID_C, tenantId: UUID_A, name: "Admin", entraGroupIds: ["group-1"] }],
      policies: [],
      models: [
        {
          id: "m1",
          tenantId: UUID_A,
          providerId: "anthropic",
          modelId: "claude-sonnet",
          enabled: true,
          allowedRoleIds: [],
          providerConfig: {},
        },
      ],
    })

    const auth = getAuth()
    const res = h.GET(auth)
    const body = await parseJson(res)

    expect(body.config.approvedModels).toHaveLength(0)
  })
})
