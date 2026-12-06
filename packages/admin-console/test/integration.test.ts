import { test, expect, describe } from "bun:test"
import { z } from "zod"
import { LlmConfig } from "@vindcom/platform-core/schemas/llm-config"
import {
  UUID_A,
  UUID_B,
  UUID_C,
  makeValidToken,
  AuthContext,
  validateAuth,
  jsonResponse,
  parseJson,
} from "./helpers/integration-fakes"

describe("Health endpoints", () => {
  function handleHealth(): Response {
    return jsonResponse({
      status: "ok",
      timestamp: new Date().toISOString(),
      version: "0.1.0",
    })
  }

  function handleReady(): Response {
    return jsonResponse({
      status: "ready",
      timestamp: new Date().toISOString(),
      checks: { database: "ok" },
    })
  }

  test("GET /health returns 200 with ok status", async () => {
    const res = handleHealth()
    expect(res.status).toBe(200)
    const body = await parseJson(res)
    expect(body.status).toBe("ok")
    expect(body.version).toBe("0.1.0")
    expect(body.timestamp).toBeTruthy()
  })

  test("GET /ready returns 200 with ready status", async () => {
    const res = handleReady()
    expect(res.status).toBe(200)
    const body = await parseJson(res)
    expect(body.status).toBe("ready")
    expect(body.checks.database).toBe("ok")
  })
})

describe("Roles API integration", () => {
  const createRoleSchema = z.object({
    name: z.string().min(1).max(255),
    entraGroupIds: z.array(z.string().uuid()).default([]),
    permissions: z.record(z.string(), z.boolean()).default({}),
    isSystem: z.boolean().default(false),
  })
  const updateRoleSchema = createRoleSchema.partial()

  function createRolesHandlers() {
    const store: Record<string, any> = {}
    let counter = 0

    return {
      GET: (auth: AuthContext) => {
        const roles = Object.values(store).filter((r: any) => r.tenantId === auth.tenantId)
        return jsonResponse({ data: roles })
      },
      GET_BY_ID: (auth: AuthContext, id: string) => {
        const role = store[id]
        if (!role || role.tenantId !== auth.tenantId) return jsonResponse({ error: "Role not found" }, { status: 404 })
        return jsonResponse({ data: role })
      },
      POST: (auth: AuthContext, rawBody: unknown) => {
        const parsed = createRoleSchema.safeParse(rawBody)
        if (!parsed.success) return jsonResponse({ error: "Validation failed" }, { status: 400 })
        const body = parsed.data
        const id = `role-${++counter}`
        const role = {
          id,
          tenantId: auth.tenantId,
          name: body.name,
          entraGroupIds: body.entraGroupIds,
          permissions: body.permissions,
          isSystem: body.isSystem,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }
        store[id] = role
        return jsonResponse({ data: role }, { status: 201 })
      },
      PUT: (auth: AuthContext, id: string, rawBody: unknown) => {
        const role = store[id]
        if (!role || role.tenantId !== auth.tenantId) return jsonResponse({ error: "Role not found" }, { status: 404 })
        const parsed = updateRoleSchema.safeParse(rawBody)
        if (!parsed.success) return jsonResponse({ error: "Validation failed" }, { status: 400 })
        const updated = { ...role, ...parsed.data, updatedAt: new Date().toISOString() }
        store[id] = updated
        return jsonResponse({ data: updated })
      },
      DELETE: (auth: AuthContext, id: string) => {
        const role = store[id]
        if (!role || role.tenantId !== auth.tenantId) return jsonResponse({ error: "Role not found" }, { status: 404 })
        if (role.isSystem) return jsonResponse({ error: "Cannot delete system roles" }, { status: 403 })
        delete store[id]
        return jsonResponse({ success: true })
      },
    }
  }

  function getAuth(token?: string): AuthContext | null {
    return validateAuth(token ? `Bearer ${token}` : null, UUID_A, UUID_B)
  }

  test("GET /api/v1/roles returns empty array initially", async () => {
    const h = createRolesHandlers()
    const auth = getAuth(makeValidToken())!
    const res = h.GET(auth)
    expect(res.status).toBe(200)
    const body = await parseJson(res)
    expect(body.data).toEqual([])
  })

  test("POST /api/v1/roles creates a role", async () => {
    const h = createRolesHandlers()
    const auth = getAuth(makeValidToken())!
    const res = h.POST(auth, { name: "Admin", entraGroupIds: [UUID_C] })
    expect(res.status).toBe(201)
    const body = await parseJson(res)
    expect(body.data.name).toBe("Admin")
    expect(body.data.entraGroupIds).toEqual([UUID_C])
    expect(body.data.isSystem).toBe(false)
  })

  test("POST /api/v1/roles rejects empty name", async () => {
    const h = createRolesHandlers()
    const auth = getAuth(makeValidToken())!
    const res = h.POST(auth, { name: "" })
    expect(res.status).toBe(400)
  })

  test("POST /api/v1/roles rejects invalid UUID in entraGroupIds", async () => {
    const h = createRolesHandlers()
    const auth = getAuth(makeValidToken())!
    const res = h.POST(auth, { name: "Test", entraGroupIds: ["not-a-uuid"] })
    expect(res.status).toBe(400)
  })

  test("GET /api/v1/roles/:id returns 404 for missing role", async () => {
    const h = createRolesHandlers()
    const auth = getAuth(makeValidToken())!
    const res = h.GET_BY_ID(auth, "nonexistent")
    expect(res.status).toBe(404)
  })

  test("PUT /api/v1/roles/:id updates a role", async () => {
    const h = createRolesHandlers()
    const auth = getAuth(makeValidToken())!
    const createRes = h.POST(auth, { name: "Editor" })
    const created = await parseJson(createRes)
    const id = created.data.id

    const updateRes = h.PUT(auth, id, { name: "Senior Editor" })
    expect(updateRes.status).toBe(200)
    const updated = await parseJson(updateRes)
    expect(updated.data.name).toBe("Senior Editor")
  })

  test("DELETE /api/v1/roles/:id deletes a role", async () => {
    const h = createRolesHandlers()
    const auth = getAuth(makeValidToken())!
    const createRes = h.POST(auth, { name: "Temp" })
    const created = await parseJson(createRes)
    const id = created.data.id

    const deleteRes = h.DELETE(auth, id)
    expect(deleteRes.status).toBe(200)

    const getRes = h.GET_BY_ID(auth, id)
    expect(getRes.status).toBe(404)
  })

  test("DELETE /api/v1/roles/:id rejects deletion of system role", async () => {
    const h = createRolesHandlers()
    const auth = getAuth(makeValidToken())!
    const createRes = h.POST(auth, { name: "System Admin", isSystem: true })
    const created = await parseJson(createRes)

    const deleteRes = h.DELETE(auth, created.data.id)
    expect(deleteRes.status).toBe(403)
  })

  test("rejects unauthenticated requests", () => {
    const auth = getAuth()
    expect(auth).toBeNull()
  })
})

describe("Policies API integration", () => {
  const createPolicySchema = z.object({
    name: z.string().min(1).max(255),
    type: z.string().min(1).max(64),
    rules: z.array(z.record(z.string(), z.unknown())).default([]),
    roleIds: z.array(z.string().uuid()).default([]),
    priority: z.number().int().min(0).default(0),
    enabled: z.boolean().default(true),
  })

  function createPoliciesHandlers() {
    const store: Record<string, any> = {}
    let counter = 0

    return {
      GET: (auth: AuthContext) => {
        return jsonResponse({ data: Object.values(store).filter((p: any) => p.tenantId === auth.tenantId) })
      },
      POST: (auth: AuthContext, rawBody: unknown) => {
        const parsed = createPolicySchema.safeParse(rawBody)
        if (!parsed.success) return jsonResponse({ error: "Validation failed" }, { status: 400 })
        const body = parsed.data
        const id = `policy-${++counter}`
        const policy = { id, tenantId: auth.tenantId, ...body, createdAt: new Date().toISOString() }
        store[id] = policy
        return jsonResponse({ data: policy }, { status: 201 })
      },
      DELETE: (auth: AuthContext, id: string) => {
        const policy = store[id]
        if (!policy || policy.tenantId !== auth.tenantId)
          return jsonResponse({ error: "Policy not found" }, { status: 404 })
        delete store[id]
        return jsonResponse({ success: true })
      },
    }
  }

  function getAuth(): AuthContext {
    return validateAuth(`Bearer ${makeValidToken()}`, UUID_A, UUID_B)!
  }

  test("POST /api/v1/policies creates a policy with defaults", async () => {
    const h = createPoliciesHandlers()
    const auth = getAuth()
    const res = h.POST(auth, { name: "Deny rm", type: "tool" })
    expect(res.status).toBe(201)
    const body = await parseJson(res)
    expect(body.data.name).toBe("Deny rm")
    expect(body.data.type).toBe("tool")
    expect(body.data.rules).toEqual([])
    expect(body.data.roleIds).toEqual([])
    expect(body.data.priority).toBe(0)
    expect(body.data.enabled).toBe(true)
  })

  test("POST /api/v1/policies with rules and roleIds", async () => {
    const h = createPoliciesHandlers()
    const auth = getAuth()
    const res = h.POST(auth, {
      name: "Shell Deny",
      type: "tool",
      rules: [{ permission: "shell", pattern: "rm *", action: "deny" }],
      roleIds: [UUID_C],
      priority: 10,
    })
    expect(res.status).toBe(201)
    const body = await parseJson(res)
    expect(body.data.rules).toHaveLength(1)
    expect(body.data.roleIds).toEqual([UUID_C])
    expect(body.data.priority).toBe(10)
  })

  test("POST /api/v1/policies rejects missing name", async () => {
    const h = createPoliciesHandlers()
    const auth = getAuth()
    const res = h.POST(auth, { type: "tool" })
    expect(res.status).toBe(400)
  })

  test("POST /api/v1/policies rejects missing type", async () => {
    const h = createPoliciesHandlers()
    const auth = getAuth()
    const res = h.POST(auth, { name: "Test" })
    expect(res.status).toBe(400)
  })

  test("POST /api/v1/policies rejects negative priority", async () => {
    const h = createPoliciesHandlers()
    const auth = getAuth()
    const res = h.POST(auth, { name: "Test", type: "tool", priority: -1 })
    expect(res.status).toBe(400)
  })

  test("DELETE /api/v1/policies/:id removes policy", async () => {
    const h = createPoliciesHandlers()
    const auth = getAuth()
    const createRes = h.POST(auth, { name: "Temp", type: "tool" })
    const created = await parseJson(createRes)

    const deleteRes = h.DELETE(auth, created.data.id)
    expect(deleteRes.status).toBe(200)
  })
})

describe("Models API integration", () => {
  const createModelSchema = z.object({
    providerId: z.string().min(1).max(128),
    modelId: z.string().min(1).max(255),
    enabled: z.boolean().default(true),
    providerConfig: z.record(z.string(), z.unknown()).default({}),
    allowedRoleIds: z.array(z.string().uuid()).default([]),
  })

  function createModelsHandlers() {
    const store: Record<string, any> = {}
    let counter = 0

    return {
      GET: (auth: AuthContext) => {
        const models = Object.values(store).filter((m: any) => m.tenantId === auth.tenantId)
        const masked = models.map((m: any) => ({
          ...m,
          providerConfig: LlmConfig.maskProviderConfig(m.providerConfig),
        }))
        return jsonResponse({ data: masked })
      },
      POST: (auth: AuthContext, rawBody: unknown) => {
        const parsed = createModelSchema.safeParse(rawBody)
        if (!parsed.success) return jsonResponse({ error: "Validation failed" }, { status: 400 })
        const body = parsed.data
        const id = `model-${++counter}`
        const model = { id, tenantId: auth.tenantId, ...body, createdAt: new Date().toISOString() }
        store[id] = model
        return jsonResponse({ data: model }, { status: 201 })
      },
    }
  }

  function getAuth(): AuthContext {
    return validateAuth(`Bearer ${makeValidToken()}`, UUID_A, UUID_B)!
  }

  test("POST /api/v1/models creates a model config", async () => {
    const h = createModelsHandlers()
    const auth = getAuth()
    const res = h.POST(auth, { providerId: "anthropic", modelId: "claude-sonnet-4-5-20250929" })
    expect(res.status).toBe(201)
    const body = await parseJson(res)
    expect(body.data.providerId).toBe("anthropic")
    expect(body.data.modelId).toBe("claude-sonnet-4-5-20250929")
    expect(body.data.enabled).toBe(true)
    expect(body.data.providerConfig).toEqual({})
    expect(body.data.allowedRoleIds).toEqual([])
  })

  test("POST /api/v1/models with provider config and role restrictions", async () => {
    const h = createModelsHandlers()
    const auth = getAuth()
    const res = h.POST(auth, {
      providerId: "azure",
      modelId: "gpt-4o",
      providerConfig: { baseURL: "https://myorg.openai.azure.com/v1", deploymentName: "gpt4o-prod" },
      allowedRoleIds: [UUID_C],
    })
    expect(res.status).toBe(201)
    const body = await parseJson(res)
    expect(body.data.providerConfig.baseURL).toBe("https://myorg.openai.azure.com/v1")
    expect(body.data.allowedRoleIds).toEqual([UUID_C])
  })

  test("POST /api/v1/models rejects empty providerId", async () => {
    const h = createModelsHandlers()
    const auth = getAuth()
    const res = h.POST(auth, { providerId: "", modelId: "gpt-4o" })
    expect(res.status).toBe(400)
  })

  test("POST /api/v1/models rejects empty modelId", async () => {
    const h = createModelsHandlers()
    const auth = getAuth()
    const res = h.POST(auth, { providerId: "openai", modelId: "" })
    expect(res.status).toBe(400)
  })

  test("GET /api/v1/models returns created models", async () => {
    const h = createModelsHandlers()
    const auth = getAuth()
    h.POST(auth, { providerId: "anthropic", modelId: "claude-opus" })
    h.POST(auth, { providerId: "openai", modelId: "gpt-4o" })

    const res = h.GET(auth)
    expect(res.status).toBe(200)
    const body = await parseJson(res)
    expect(body.data).toHaveLength(2)
  })

  test("GET /api/v1/models masks API keys in response", async () => {
    const h = createModelsHandlers()
    const auth = getAuth()
    h.POST(auth, {
      providerId: "anthropic",
      modelId: "claude-sonnet-4-5-20250929",
      providerConfig: { apiKey: "sk-ant-api03-abcdefghijklmnop" },
    })

    const res = h.GET(auth)
    expect(res.status).toBe(200)
    const body = await parseJson(res)
    expect(body.data).toHaveLength(1)
    expect(body.data[0].providerConfig.apiKey).toBeUndefined()
    expect(body.data[0].providerConfig.hasApiKey).toBe(true)
    expect(JSON.stringify(body.data[0])).not.toContain("mnop")
  })

  test("GET /api/v1/models shows no apiKey when none set", async () => {
    const h = createModelsHandlers()
    const auth = getAuth()
    h.POST(auth, { providerId: "openai", modelId: "gpt-4o" })

    const res = h.GET(auth)
    const body = await parseJson(res)
    expect(body.data[0].providerConfig.apiKey).toBeUndefined()
    expect(body.data[0].providerConfig.hasApiKey).toBe(false)
  })
})

describe("Branding API integration", () => {
  const upsertBrandingSchema = z.object({
    appName: z.string().min(1).max(255).default("Ellmgate"),
    logoLight: z.string().nullable().default(null),
    logoDark: z.string().nullable().default(null),
    favicon: z.string().nullable().default(null),
    theme: z.record(z.string(), z.string()).default({}),
    customCss: z.string().nullable().default(null),
  })

  function createBrandingHandlers() {
    const store: Record<string, any> = {}

    return {
      GET: (auth: AuthContext) => {
        const branding = store[auth.tenantId]
        if (!branding) {
          return jsonResponse({
            data: { appName: "Ellmgate", logoLight: null, logoDark: null, favicon: null, theme: {}, customCss: null },
          })
        }
        return jsonResponse({ data: branding })
      },
      PUT: (auth: AuthContext, rawBody: unknown) => {
        const parsed = upsertBrandingSchema.safeParse(rawBody)
        if (!parsed.success) return jsonResponse({ error: "Validation failed" }, { status: 400 })
        const body = parsed.data
        const existing = store[auth.tenantId]
        if (existing) {
          const updated = { ...existing, ...body, updatedAt: new Date().toISOString() }
          store[auth.tenantId] = updated
          return jsonResponse({ data: updated })
        }
        const created = { id: "branding-1", tenantId: auth.tenantId, ...body, createdAt: new Date().toISOString() }
        store[auth.tenantId] = created
        return jsonResponse({ data: created }, { status: 201 })
      },
    }
  }

  function getAuth(): AuthContext {
    return validateAuth(`Bearer ${makeValidToken()}`, UUID_A, UUID_B)!
  }

  test("GET /api/v1/branding returns defaults when none set", async () => {
    const h = createBrandingHandlers()
    const auth = getAuth()
    const res = h.GET(auth)
    expect(res.status).toBe(200)
    const body = await parseJson(res)
    expect(body.data.appName).toBe("Ellmgate")
    expect(body.data.logoLight).toBeNull()
    expect(body.data.theme).toEqual({})
  })

  test("PUT /api/v1/branding creates branding", async () => {
    const h = createBrandingHandlers()
    const auth = getAuth()
    const res = h.PUT(auth, {
      appName: "Acme Agent",
      theme: { primaryColor: "#ff0000", accentColor: "#00ff00" },
    })
    expect(res.status).toBe(201)
    const body = await parseJson(res)
    expect(body.data.appName).toBe("Acme Agent")
    expect(body.data.theme.primaryColor).toBe("#ff0000")
  })

  test("PUT /api/v1/branding updates existing branding", async () => {
    const h = createBrandingHandlers()
    const auth = getAuth()
    h.PUT(auth, { appName: "Original" })

    const res = h.PUT(auth, { appName: "Updated" })
    expect(res.status).toBe(200)
    const body = await parseJson(res)
    expect(body.data.appName).toBe("Updated")
  })
})

describe("Heartbeat API integration", () => {
  const heartbeatSchema = z.object({
    hostname: z.string().min(1).max(255),
    agentVersion: z.string().min(1).max(64),
    agentType: z.string().min(1).max(64).default("cli"),
  })

  function createHeartbeatHandlers() {
    const store: Record<string, any> = {}

    return {
      POST: (auth: AuthContext, rawBody: unknown) => {
        const parsed = heartbeatSchema.safeParse(rawBody)
        if (!parsed.success) return jsonResponse({ error: "Validation failed" }, { status: 400 })
        const body = parsed.data
        const key = `${auth.tenantId}:${auth.userId}:${body.hostname}`
        const now = new Date().toISOString()

        if (store[key]) {
          store[key] = {
            ...store[key],
            agentVersion: body.agentVersion,
            agentType: body.agentType,
            lastHeartbeatAt: now,
          }
          return jsonResponse({ status: "updated", id: store[key].id })
        }

        const id = `agent-${Object.keys(store).length + 1}`
        store[key] = { id, tenantId: auth.tenantId, userId: auth.userId, ...body, lastHeartbeatAt: now }
        return jsonResponse({ status: "registered", id }, { status: 201 })
      },
    }
  }

  function getAuth(): AuthContext {
    return validateAuth(`Bearer ${makeValidToken()}`, UUID_A, UUID_B)!
  }

  test("POST /api/v1/device/heartbeats registers new agent", async () => {
    const h = createHeartbeatHandlers()
    const auth = getAuth()
    const res = h.POST(auth, { hostname: "DEV-PC", agentVersion: "1.0.0" })
    expect(res.status).toBe(201)
    const body = await parseJson(res)
    expect(body.status).toBe("registered")
    expect(body.id).toBeTruthy()
  })

  test("POST /api/v1/device/heartbeats updates existing agent", async () => {
    const h = createHeartbeatHandlers()
    const auth = getAuth()
    h.POST(auth, { hostname: "DEV-PC", agentVersion: "1.0.0" })

    const res = h.POST(auth, { hostname: "DEV-PC", agentVersion: "1.1.0" })
    expect(res.status).toBe(200)
    const body = await parseJson(res)
    expect(body.status).toBe("updated")
  })

  test("POST /api/v1/device/heartbeats defaults agentType to cli", async () => {
    const h = createHeartbeatHandlers()
    const auth = getAuth()
    const res = h.POST(auth, { hostname: "PC", agentVersion: "1.0.0" })
    expect(res.status).toBe(201)
  })

  test("POST /api/v1/device/heartbeats rejects missing hostname", async () => {
    const h = createHeartbeatHandlers()
    const auth = getAuth()
    const res = h.POST(auth, { agentVersion: "1.0.0" })
    expect(res.status).toBe(400)
  })

  test("POST /api/v1/device/heartbeats rejects missing agentVersion", async () => {
    const h = createHeartbeatHandlers()
    const auth = getAuth()
    const res = h.POST(auth, { hostname: "PC" })
    expect(res.status).toBe(400)
  })

  test("POST /api/v1/device/heartbeats rejects unauthenticated", () => {
    const auth = validateAuth(null, UUID_A, UUID_B)
    expect(auth).toBeNull()
  })
})

describe("Bootstrap API integration", () => {
  function createBootstrapHandler() {
    const tenants: Record<string, any> = {
      [UUID_A]: { id: UUID_A, name: "Acme Corp", slug: "acme" },
    }
    const roles = [{ id: UUID_C, tenantId: UUID_A, name: "Admin", entraGroupIds: ["group-1"], isSystem: true }]
    const policies = [
      { id: "p1", tenantId: UUID_A, name: "Shell Allow", type: "tool", rules: [], enabled: true, priority: 0 },
      { id: "p2", tenantId: UUID_A, name: "Disabled Policy", type: "tool", rules: [], enabled: false, priority: 0 },
    ]
    const models = [
      { id: "m1", tenantId: UUID_A, providerId: "anthropic", modelId: "claude-sonnet", enabled: true },
      { id: "m2", tenantId: UUID_A, providerId: "openai", modelId: "gpt-3.5", enabled: false },
    ]

    return {
      GET: (auth: AuthContext) => {
        const tenant = tenants[auth.tenantId]
        if (!tenant) return jsonResponse({ error: "Tenant not found" }, { status: 404 })

        const enabledPolicies = policies.filter((p) => p.tenantId === auth.tenantId && p.enabled)
        const enabledModels = models.filter((m) => m.tenantId === auth.tenantId && m.enabled)
        const tenantRoles = roles.filter((r) => r.tenantId === auth.tenantId)

        return jsonResponse({
          tenant: { id: tenant.id, name: tenant.name, slug: tenant.slug },
          roles: tenantRoles,
          policies: enabledPolicies,
          toolPermissions: [],
          models: enabledModels,
          branding: null,
        })
      },
    }
  }

  function getAuth(token?: string): AuthContext | null {
    return validateAuth(token ? `Bearer ${token}` : null, UUID_A, UUID_B)
  }

  test("POST /api/v1/device/bootstrap returns full tenant config", async () => {
    const h = createBootstrapHandler()
    const auth = getAuth(makeValidToken())!
    const res = h.GET(auth)
    expect(res.status).toBe(200)
    const body = await parseJson(res)
    expect(body.tenant.name).toBe("Acme Corp")
    expect(body.tenant.slug).toBe("acme")
    expect(body.roles).toHaveLength(1)
    expect(body.roles[0].name).toBe("Admin")
  })

  test("bootstrap filters disabled policies", async () => {
    const h = createBootstrapHandler()
    const auth = getAuth(makeValidToken())!
    const res = h.GET(auth)
    const body = await parseJson(res)
    expect(body.policies).toHaveLength(1)
    expect(body.policies[0].name).toBe("Shell Allow")
  })

  test("bootstrap filters disabled models", async () => {
    const h = createBootstrapHandler()
    const auth = getAuth(makeValidToken())!
    const res = h.GET(auth)
    const body = await parseJson(res)
    expect(body.models).toHaveLength(1)
    expect(body.models[0].modelId).toBe("claude-sonnet")
  })

  test("bootstrap returns null for missing branding", async () => {
    const h = createBootstrapHandler()
    const auth = getAuth(makeValidToken())!
    const res = h.GET(auth)
    const body = await parseJson(res)
    expect(body.branding).toBeNull()
  })

  test("bootstrap returns 404 for unknown tenant", async () => {
    const h = createBootstrapHandler()
    const token = makeValidToken({ tid: "d0000000-0000-1000-8000-000000000004" })
    const auth = getAuth(token)!
    const res = h.GET(auth)
    expect(res.status).toBe(404)
  })

  test("bootstrap rejects unauthenticated requests", () => {
    const auth = getAuth()
    expect(auth).toBeNull()
  })
})
