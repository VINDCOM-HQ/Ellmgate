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

describe("Policies API extended", () => {
  const createPolicySchema = z.object({
    name: z.string().min(1).max(255),
    type: z.string().min(1).max(64),
    rules: z.array(z.record(z.string(), z.unknown())).default([]),
    roleIds: z.array(z.string().uuid()).default([]),
    priority: z.number().int().min(0).default(0),
    enabled: z.boolean().default(true),
  })
  const updatePolicySchema = createPolicySchema.partial()

  function createPoliciesHandlers() {
    const store: Record<string, FakeRow> = {}
    let counter = 0

    return {
      GET: (auth: AuthContext) => {
        return jsonResponse({ data: Object.values(store).filter((p: FakeRow) => p.tenantId === auth.tenantId) })
      },
      GET_BY_ID: (auth: AuthContext, id: string) => {
        const policy = store[id]
        if (!policy || policy.tenantId !== auth.tenantId)
          return jsonResponse({ error: "Policy not found" }, { status: 404 })
        return jsonResponse({ data: policy })
      },
      POST: (auth: AuthContext, rawBody: unknown) => {
        const parsed = createPolicySchema.safeParse(rawBody)
        if (!parsed.success) return jsonResponse({ error: "Validation failed" }, { status: 400 })
        const body = parsed.data
        const id = `policy-${++counter}`
        const policy = {
          id,
          tenantId: auth.tenantId,
          ...body,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }
        store[id] = policy
        return jsonResponse({ data: policy }, { status: 201 })
      },
      PUT: (auth: AuthContext, id: string, rawBody: unknown) => {
        const policy = store[id]
        if (!policy || policy.tenantId !== auth.tenantId)
          return jsonResponse({ error: "Policy not found" }, { status: 404 })
        const parsed = updatePolicySchema.safeParse(rawBody)
        if (!parsed.success) return jsonResponse({ error: "Validation failed" }, { status: 400 })
        const updated = { ...policy, ...parsed.data, updatedAt: new Date().toISOString() }
        store[id] = updated
        return jsonResponse({ data: updated })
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

  test("PUT /api/v1/policies/:id updates policy name and priority", async () => {
    const h = createPoliciesHandlers()
    const auth = getAuth()
    const createRes = h.POST(auth, { name: "Original", type: "tool", priority: 5 })
    const created = await parseJson(createRes)

    const res = h.PUT(auth, created.data.id, { name: "Updated", priority: 10 })
    expect(res.status).toBe(200)
    const body = await parseJson(res)
    expect(body.data.name).toBe("Updated")
    expect(body.data.priority).toBe(10)
  })

  test("PUT /api/v1/policies/:id updates rules", async () => {
    const h = createPoliciesHandlers()
    const auth = getAuth()
    const createRes = h.POST(auth, { name: "Shell", type: "tool" })
    const created = await parseJson(createRes)

    const rules = [
      { permission: "shell", pattern: "rm *", action: "deny" },
      { permission: "shell", pattern: "*", action: "ask" },
    ]
    const res = h.PUT(auth, created.data.id, { rules })
    expect(res.status).toBe(200)
    const body = await parseJson(res)
    expect(body.data.rules).toHaveLength(2)
    expect(body.data.rules[0].action).toBe("deny")
  })

  test("PUT /api/v1/policies/:id updates roleIds", async () => {
    const h = createPoliciesHandlers()
    const auth = getAuth()
    const createRes = h.POST(auth, { name: "Scoped", type: "tool" })
    const created = await parseJson(createRes)

    const res = h.PUT(auth, created.data.id, { roleIds: [UUID_C] })
    expect(res.status).toBe(200)
    const body = await parseJson(res)
    expect(body.data.roleIds).toEqual([UUID_C])
  })

  test("PUT /api/v1/policies/:id toggles enabled", async () => {
    const h = createPoliciesHandlers()
    const auth = getAuth()
    const createRes = h.POST(auth, { name: "Toggle", type: "tool", enabled: true })
    const created = await parseJson(createRes)

    const res = h.PUT(auth, created.data.id, { enabled: false })
    expect(res.status).toBe(200)
    const body = await parseJson(res)
    expect(body.data.enabled).toBe(false)
  })

  test("PUT /api/v1/policies/:id returns 404 for unknown id", async () => {
    const h = createPoliciesHandlers()
    const auth = getAuth()
    const res = h.PUT(auth, "policy-nonexistent", { name: "Ghost" })
    expect(res.status).toBe(404)
  })

  test("GET /api/v1/policies/:id returns single policy", async () => {
    const h = createPoliciesHandlers()
    const auth = getAuth()
    const createRes = h.POST(auth, { name: "Lookup", type: "file" })
    const created = await parseJson(createRes)

    const res = h.GET_BY_ID(auth, created.data.id)
    expect(res.status).toBe(200)
    const body = await parseJson(res)
    expect(body.data.name).toBe("Lookup")
    expect(body.data.type).toBe("file")
  })

  test("DELETE then GET returns 404", async () => {
    const h = createPoliciesHandlers()
    const auth = getAuth()
    const createRes = h.POST(auth, { name: "Del", type: "tool" })
    const created = await parseJson(createRes)

    h.DELETE(auth, created.data.id)
    const getRes = h.GET_BY_ID(auth, created.data.id)
    expect(getRes.status).toBe(404)
  })
})

describe("Models allowedRoleIds CRUD", () => {
  const createModelSchema = z.object({
    providerId: z.string().min(1).max(128),
    modelId: z.string().min(1).max(255),
    enabled: z.boolean().default(true),
    providerConfig: z.record(z.string(), z.unknown()).default({}),
    allowedRoleIds: z.array(z.string().uuid()).default([]),
  })
  const updateModelSchema = createModelSchema.partial()

  function createModelsHandlers() {
    const store: Record<string, FakeRow> = {}
    let counter = 0

    return {
      GET: (auth: AuthContext) => {
        return jsonResponse({ data: Object.values(store).filter((m: FakeRow) => m.tenantId === auth.tenantId) })
      },
      POST: (auth: AuthContext, rawBody: unknown) => {
        const parsed = createModelSchema.safeParse(rawBody)
        if (!parsed.success) return jsonResponse({ error: "Validation failed" }, { status: 400 })
        const id = `model-${++counter}`
        const model = {
          id,
          tenantId: auth.tenantId,
          ...parsed.data,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }
        store[id] = model
        return jsonResponse({ data: model }, { status: 201 })
      },
      PUT: (auth: AuthContext, id: string, rawBody: unknown) => {
        const model = store[id]
        if (!model || model.tenantId !== auth.tenantId)
          return jsonResponse({ error: "Model not found" }, { status: 404 })
        const parsed = updateModelSchema.safeParse(rawBody)
        if (!parsed.success) return jsonResponse({ error: "Validation failed" }, { status: 400 })
        const updated = { ...model, ...parsed.data, updatedAt: new Date().toISOString() }
        store[id] = updated
        return jsonResponse({ data: updated })
      },
    }
  }

  function getAuth(): AuthContext {
    return validateAuth(`Bearer ${makeValidToken()}`, UUID_A, UUID_B)!
  }

  test("POST creates model with allowedRoleIds", async () => {
    const h = createModelsHandlers()
    const auth = getAuth()
    const res = h.POST(auth, {
      providerId: "anthropic",
      modelId: "claude-opus",
      allowedRoleIds: [UUID_C],
    })
    expect(res.status).toBe(201)
    const body = await parseJson(res)
    expect(body.data.allowedRoleIds).toEqual([UUID_C])
  })

  test("PUT updates allowedRoleIds", async () => {
    const h = createModelsHandlers()
    const auth = getAuth()
    const createRes = h.POST(auth, { providerId: "anthropic", modelId: "claude-sonnet" })
    const created = await parseJson(createRes)
    expect(created.data.allowedRoleIds).toEqual([])

    const res = h.PUT(auth, created.data.id, { allowedRoleIds: [UUID_C, UUID_B] })
    expect(res.status).toBe(200)
    const body = await parseJson(res)
    expect(body.data.allowedRoleIds).toEqual([UUID_C, UUID_B])
  })

  test("PUT clears allowedRoleIds back to empty", async () => {
    const h = createModelsHandlers()
    const auth = getAuth()
    const createRes = h.POST(auth, {
      providerId: "openai",
      modelId: "gpt-4o",
      allowedRoleIds: [UUID_C],
    })
    const created = await parseJson(createRes)

    const res = h.PUT(auth, created.data.id, { allowedRoleIds: [] })
    expect(res.status).toBe(200)
    const body = await parseJson(res)
    expect(body.data.allowedRoleIds).toEqual([])
  })

  test("POST rejects invalid UUIDs in allowedRoleIds", async () => {
    const h = createModelsHandlers()
    const auth = getAuth()
    const res = h.POST(auth, {
      providerId: "anthropic",
      modelId: "claude-opus",
      allowedRoleIds: ["not-a-uuid"],
    })
    expect(res.status).toBe(400)
  })
})

describe("Config ETag API integration", () => {
  function computeETag(data: unknown): string {
    const json = JSON.stringify(data)
    let hash = 0
    for (let i = 0; i < json.length; i++) {
      const char = json.charCodeAt(i)
      hash = ((hash << 5) - hash + char) | 0
    }
    return `"${Math.abs(hash).toString(36)}"`
  }

  function createConfigHandler() {
    const data = {
      policies: [{ id: "p1", name: "Shell Allow", enabled: true }],
      models: [{ id: "m1", providerId: "anthropic", modelId: "claude-sonnet", enabled: true }],
      branding: null,
      toolPermissions: [],
    }

    return {
      GET: (ifNoneMatch: string | null) => {
        const etag = computeETag(data)
        if (ifNoneMatch === etag) {
          return new Response(null, { status: 304 })
        }
        return new Response(JSON.stringify(data), {
          status: 200,
          headers: { "Content-Type": "application/json", ETag: etag },
        })
      },
    }
  }

  test("GET /api/v1/device/config returns data with ETag", async () => {
    const h = createConfigHandler()
    const res = h.GET(null)
    expect(res.status).toBe(200)
    const etag = res.headers.get("ETag")
    expect(etag).toBeTruthy()
    expect(etag!.startsWith('"')).toBe(true)
    const body = await res.json()
    expect(body.policies).toHaveLength(1)
    expect(body.models).toHaveLength(1)
  })

  test("GET /api/v1/device/config returns 304 when ETag matches", async () => {
    const h = createConfigHandler()
    const firstRes = h.GET(null)
    const etag = firstRes.headers.get("ETag")!

    const secondRes = h.GET(etag)
    expect(secondRes.status).toBe(304)
  })

  test("GET /api/v1/device/config returns 200 when ETag does not match", async () => {
    const h = createConfigHandler()
    const res = h.GET('"stale-etag"')
    expect(res.status).toBe(200)
  })
})

describe("MCP Servers API integration", () => {
  const MASKED_SENTINEL = "••••••"

  const createMcpServerSchema = z.object({
    name: z.string().min(1).max(128),
    description: z.string().max(512).optional(),
    type: z.enum(["local", "remote", "sse"]).default("local"),
    command: z.array(z.string()).default([]),
    args: z.array(z.string()).default([]),
    env: z.record(z.string(), z.string()).default({}),
    secrets: z.record(z.string(), z.string()).default({}),
    headers: z.record(z.string(), z.string()).default({}),
    url: z.string().url().optional(),
    enabled: z.boolean().default(true),
  })

  const updateMcpServerSchema = z
    .object({
      name: z.string().min(1).max(128),
      description: z.string().max(512).optional(),
      type: z.enum(["local", "remote", "sse"]),
      command: z.array(z.string()),
      args: z.array(z.string()),
      env: z.record(z.string(), z.string()),
      secrets: z.record(z.string(), z.string()),
      headers: z.record(z.string(), z.string()),
      url: z.string().url().optional(),
      enabled: z.boolean(),
    })
    .partial()

  function maskSecrets<T extends { secrets?: Record<string, string>; headers?: Record<string, string> }>(server: T): T {
    const masked = { ...server }
    if (masked.secrets && Object.keys(masked.secrets).length > 0) {
      masked.secrets = Object.fromEntries(Object.keys(masked.secrets).map((k) => [k, MASKED_SENTINEL]))
    }
    if (masked.headers && Object.keys(masked.headers).length > 0) {
      masked.headers = Object.fromEntries(Object.keys(masked.headers).map((k) => [k, MASKED_SENTINEL]))
    }
    return masked
  }

  function mergeProtectedFields(
    incoming: Record<string, string> | undefined,
    existing: Record<string, string>,
  ): Record<string, string> | undefined {
    if (!incoming) return undefined
    const merged: Record<string, string> = {}
    for (const [key, value] of Object.entries(incoming)) {
      merged[key] = value === MASKED_SENTINEL ? (existing[key] ?? "") : value
    }
    return merged
  }

  function createMcpServersHandlers() {
    const store: Record<string, FakeRow> = {}
    let counter = 0

    return {
      GET: (auth: AuthContext) => {
        const servers = Object.values(store).filter((s: FakeRow) => s.tenantId === auth.tenantId)
        return jsonResponse({ data: servers.map(maskSecrets) })
      },
      GET_BY_ID: (auth: AuthContext, id: string) => {
        const server = store[id]
        if (!server || server.tenantId !== auth.tenantId) {
          return jsonResponse({ error: "MCP server not found" }, { status: 404 })
        }
        return jsonResponse({ data: maskSecrets(server) })
      },
      POST: (auth: AuthContext, rawBody: unknown) => {
        const parsed = createMcpServerSchema.safeParse(rawBody)
        if (!parsed.success) return jsonResponse({ error: "Validation failed" }, { status: 400 })
        const body = parsed.data
        const id = `mcp-${++counter}`
        const server = {
          id,
          tenantId: auth.tenantId,
          ...body,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }
        store[id] = server
        return jsonResponse({ data: maskSecrets(server) }, { status: 201 })
      },
      PUT: (auth: AuthContext, id: string, rawBody: unknown) => {
        const server = store[id]
        if (!server || server.tenantId !== auth.tenantId) {
          return jsonResponse({ error: "MCP server not found" }, { status: 404 })
        }
        const parsed = updateMcpServerSchema.safeParse(rawBody)
        if (!parsed.success) return jsonResponse({ error: "Validation failed" }, { status: 400 })
        const updateData: Record<string, unknown> = { ...parsed.data }
        const mergedSecrets = mergeProtectedFields(parsed.data.secrets, server.secrets ?? {})
        if (mergedSecrets !== undefined) updateData.secrets = mergedSecrets
        const mergedHeaders = mergeProtectedFields(parsed.data.headers, server.headers ?? {})
        if (mergedHeaders !== undefined) updateData.headers = mergedHeaders
        const updated = { ...server, ...updateData, updatedAt: new Date().toISOString() }
        store[id] = updated
        return jsonResponse({ data: maskSecrets(updated) })
      },
      DELETE: (auth: AuthContext, id: string) => {
        const server = store[id]
        if (!server || server.tenantId !== auth.tenantId) {
          return jsonResponse({ error: "MCP server not found" }, { status: 404 })
        }
        delete store[id]
        return jsonResponse({ success: true })
      },
    }
  }

  function getAuth(): AuthContext {
    return validateAuth(`Bearer ${makeValidToken()}`, UUID_A, UUID_B)!
  }

  test("POST /api/v1/mcp-servers creates server with valid data", async () => {
    const h = createMcpServersHandlers()
    const auth = getAuth()
    const res = h.POST(auth, {
      name: "github",
      description: "GitHub MCP server",
      type: "local",
      command: ["npx", "@modelcontextprotocol/server-github"],
      env: { GITHUB_TOKEN: "ghp_test123" },
    })
    expect(res.status).toBe(201)
    const body = await parseJson(res)
    expect(body.data.name).toBe("github")
    expect(body.data.type).toBe("local")
    expect(body.data.command).toEqual(["npx", "@modelcontextprotocol/server-github"])
    expect(body.data.env.GITHUB_TOKEN).toBe("ghp_test123")
    expect(body.data.enabled).toBe(true)
  })

  test("POST /api/v1/mcp-servers rejects missing name", async () => {
    const h = createMcpServersHandlers()
    const auth = getAuth()
    const res = h.POST(auth, { type: "local", command: ["echo", "hello"] })
    expect(res.status).toBe(400)
  })

  test("POST /api/v1/mcp-servers creates remote server with URL", async () => {
    const h = createMcpServersHandlers()
    const auth = getAuth()
    const res = h.POST(auth, {
      name: "remote-tools",
      type: "remote",
      url: "https://mcp.example.com/v1",
    })
    expect(res.status).toBe(201)
    const body = await parseJson(res)
    expect(body.data.type).toBe("remote")
    expect(body.data.url).toBe("https://mcp.example.com/v1")
  })

  test("GET /api/v1/mcp-servers lists servers filtered by tenant", async () => {
    const h = createMcpServersHandlers()
    const auth = getAuth()
    h.POST(auth, { name: "server-a", command: ["a"] })
    h.POST(auth, { name: "server-b", command: ["b"] })

    const res = h.GET(auth)
    expect(res.status).toBe(200)
    const body = await parseJson(res)
    expect(body.data).toHaveLength(2)
  })

  test("GET /api/v1/mcp-servers/:id returns single server", async () => {
    const h = createMcpServersHandlers()
    const auth = getAuth()
    const createRes = h.POST(auth, { name: "lookup-me", command: ["test"] })
    const created = await parseJson(createRes)

    const res = h.GET_BY_ID(auth, created.data.id)
    expect(res.status).toBe(200)
    const body = await parseJson(res)
    expect(body.data.name).toBe("lookup-me")
  })

  test("GET /api/v1/mcp-servers/:id returns 404 for unknown id", async () => {
    const h = createMcpServersHandlers()
    const auth = getAuth()
    const res = h.GET_BY_ID(auth, "mcp-nonexistent")
    expect(res.status).toBe(404)
  })

  test("PUT /api/v1/mcp-servers/:id updates server fields", async () => {
    const h = createMcpServersHandlers()
    const auth = getAuth()
    const createRes = h.POST(auth, { name: "original", command: ["old"] })
    const created = await parseJson(createRes)

    const res = h.PUT(auth, created.data.id, { name: "renamed", command: ["new"] })
    expect(res.status).toBe(200)
    const body = await parseJson(res)
    expect(body.data.name).toBe("renamed")
    expect(body.data.command).toEqual(["new"])
  })

  test("PUT /api/v1/mcp-servers/:id toggles enabled", async () => {
    const h = createMcpServersHandlers()
    const auth = getAuth()
    const createRes = h.POST(auth, { name: "toggle-me", command: ["test"] })
    const created = await parseJson(createRes)
    expect(created.data.enabled).toBe(true)

    const res = h.PUT(auth, created.data.id, { enabled: false })
    expect(res.status).toBe(200)
    const body = await parseJson(res)
    expect(body.data.enabled).toBe(false)
  })

  test("DELETE /api/v1/mcp-servers/:id removes server", async () => {
    const h = createMcpServersHandlers()
    const auth = getAuth()
    const createRes = h.POST(auth, { name: "delete-me", command: ["test"] })
    const created = await parseJson(createRes)

    const deleteRes = h.DELETE(auth, created.data.id)
    expect(deleteRes.status).toBe(200)
    const deleteBody = await parseJson(deleteRes)
    expect(deleteBody.success).toBe(true)

    const getRes = h.GET_BY_ID(auth, created.data.id)
    expect(getRes.status).toBe(404)
  })

  test("DELETE /api/v1/mcp-servers/:id returns 404 for unknown id", async () => {
    const h = createMcpServersHandlers()
    const auth = getAuth()
    const res = h.DELETE(auth, "mcp-nonexistent")
    expect(res.status).toBe(404)
  })

  test("POST /api/v1/mcp-servers creates server with secrets", async () => {
    const h = createMcpServersHandlers()
    const auth = getAuth()
    const res = h.POST(auth, {
      name: "github-with-secrets",
      type: "local",
      command: ["npx", "@mcp/server-github"],
      env: { LOG_LEVEL: "debug" },
      secrets: { GITHUB_TOKEN: "ghp_real_secret_123" },
    })
    expect(res.status).toBe(201)
    const body = await parseJson(res)
    expect(body.data.name).toBe("github-with-secrets")
    expect(body.data.secrets.GITHUB_TOKEN).toBe(MASKED_SENTINEL)
    expect(body.data.env.LOG_LEVEL).toBe("debug")
  })

  test("GET /api/v1/mcp-servers masks secret values", async () => {
    const h = createMcpServersHandlers()
    const auth = getAuth()
    h.POST(auth, {
      name: "secret-server",
      secrets: { API_KEY: "sk-real-key", TOKEN: "tok-real" },
    })
    const res = h.GET(auth)
    const body = await parseJson(res)
    expect(body.data[0].secrets.API_KEY).toBe(MASKED_SENTINEL)
    expect(body.data[0].secrets.TOKEN).toBe(MASKED_SENTINEL)
  })

  test("PUT /api/v1/mcp-servers/:id with masked sentinel preserves existing secrets", async () => {
    const h = createMcpServersHandlers()
    const auth = getAuth()
    const createRes = h.POST(auth, {
      name: "preserve-test",
      secrets: { TOKEN: "real-secret-value" },
    })
    const created = await parseJson(createRes)

    const res = h.PUT(auth, created.data.id, {
      name: "renamed",
      secrets: { TOKEN: MASKED_SENTINEL },
    })
    expect(res.status).toBe(200)
    const body = await parseJson(res)
    expect(body.data.name).toBe("renamed")
    expect(body.data.secrets.TOKEN).toBe(MASKED_SENTINEL)

    const getRes = h.GET_BY_ID(auth, created.data.id)
    const getBody = await parseJson(getRes)
    expect(getBody.data.secrets.TOKEN).toBe(MASKED_SENTINEL)
  })

  test("PUT /api/v1/mcp-servers/:id with new secret values updates them", async () => {
    const h = createMcpServersHandlers()
    const auth = getAuth()
    const createRes = h.POST(auth, {
      name: "update-secrets-test",
      secrets: { OLD_TOKEN: "old-value" },
    })
    const created = await parseJson(createRes)

    const res = h.PUT(auth, created.data.id, {
      secrets: { OLD_TOKEN: "brand-new-value" },
    })
    expect(res.status).toBe(200)
    const body = await parseJson(res)
    expect(body.data.secrets.OLD_TOKEN).toBe(MASKED_SENTINEL)
  })

  test("POST /api/v1/mcp-servers creates remote server with headers", async () => {
    const h = createMcpServersHandlers()
    const auth = getAuth()
    const res = h.POST(auth, {
      name: "remote-with-auth",
      type: "remote",
      url: "https://mcp.example.com/v1",
      headers: { Authorization: "Bearer sk-secret-token", "X-Custom": "value" },
    })
    expect(res.status).toBe(201)
    const body = await parseJson(res)
    expect(body.data.type).toBe("remote")
    expect(body.data.headers.Authorization).toBe(MASKED_SENTINEL)
    expect(body.data.headers["X-Custom"]).toBe(MASKED_SENTINEL)
  })

  test("GET /api/v1/mcp-servers/:id masks header values", async () => {
    const h = createMcpServersHandlers()
    const auth = getAuth()
    const createRes = h.POST(auth, {
      name: "remote-masked-headers",
      type: "sse",
      url: "https://sse.example.com",
      headers: { "X-Api-Key": "real-api-key" },
    })
    const created = await parseJson(createRes)

    const res = h.GET_BY_ID(auth, created.data.id)
    const body = await parseJson(res)
    expect(body.data.headers["X-Api-Key"]).toBe(MASKED_SENTINEL)
  })
})
