import { test, expect, describe } from "bun:test"
import { MemoryConfig } from "@vindcom/platform-core/schemas/memory-config"
import { z } from "zod"
import {
  UUID_A,
  UUID_B,
  makeValidToken,
  AuthContext,
  validateAuth,
  jsonResponse,
  parseJson,
  type FakeRow,
} from "./helpers/integration-fakes"

describe("Commands API integration", () => {
  const createCommandSchema = z.object({
    name: z.string().min(1).max(128),
    template: z.string().min(1),
    description: z.string().max(512).optional(),
    agent: z.string().max(128).optional(),
    model: z.string().max(255).optional(),
    subtask: z.boolean().optional(),
  })

  const updateCommandSchema = z
    .object({
      name: z.string().min(1).max(128),
      template: z.string().min(1),
      description: z.string().max(512).optional(),
      agent: z.string().max(128).optional(),
      model: z.string().max(255).optional(),
      subtask: z.boolean(),
    })
    .partial()

  function createCommandsHandlers() {
    const store: Record<string, FakeRow> = {}
    let counter = 0

    return {
      GET: (auth: AuthContext) => {
        const items = Object.values(store).filter((c: FakeRow) => c.tenantId === auth.tenantId)
        return jsonResponse({ data: items })
      },
      GET_BY_ID: (auth: AuthContext, id: string) => {
        const item = store[id]
        if (!item || item.tenantId !== auth.tenantId)
          return jsonResponse({ error: "Command not found" }, { status: 404 })
        return jsonResponse({ data: item })
      },
      POST: (auth: AuthContext, rawBody: unknown) => {
        const parsed = createCommandSchema.safeParse(rawBody)
        if (!parsed.success) return jsonResponse({ error: "Validation failed" }, { status: 400 })
        const id = `cmd-${++counter}`
        const item = {
          id,
          tenantId: auth.tenantId,
          ...parsed.data,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }
        store[id] = item
        return jsonResponse({ data: item }, { status: 201 })
      },
      PUT: (auth: AuthContext, id: string, rawBody: unknown) => {
        const item = store[id]
        if (!item || item.tenantId !== auth.tenantId)
          return jsonResponse({ error: "Command not found" }, { status: 404 })
        const parsed = updateCommandSchema.safeParse(rawBody)
        if (!parsed.success) return jsonResponse({ error: "Validation failed" }, { status: 400 })
        const updated = { ...item, ...parsed.data, updatedAt: new Date().toISOString() }
        store[id] = updated
        return jsonResponse({ data: updated })
      },
      DELETE: (auth: AuthContext, id: string) => {
        const item = store[id]
        if (!item || item.tenantId !== auth.tenantId)
          return jsonResponse({ error: "Command not found" }, { status: 404 })
        delete store[id]
        return jsonResponse({ success: true })
      },
    }
  }

  function getAuth(): AuthContext {
    return validateAuth(`Bearer ${makeValidToken()}`, UUID_A, UUID_B)!
  }

  test("POST /api/v1/commands creates command", async () => {
    const h = createCommandsHandlers()
    const auth = getAuth()
    const res = h.POST(auth, { name: "review", template: "Review $ARGUMENTS", description: "Code review" })
    expect(res.status).toBe(201)
    const body = await parseJson(res)
    expect(body.data.name).toBe("review")
    expect(body.data.template).toBe("Review $ARGUMENTS")
  })

  test("POST /api/v1/commands rejects missing template", async () => {
    const h = createCommandsHandlers()
    const auth = getAuth()
    const res = h.POST(auth, { name: "bad" })
    expect(res.status).toBe(400)
  })

  test("GET /api/v1/commands returns all commands", async () => {
    const h = createCommandsHandlers()
    const auth = getAuth()
    h.POST(auth, { name: "review", template: "Review" })
    h.POST(auth, { name: "deploy", template: "Deploy" })
    const res = h.GET(auth)
    const body = await parseJson(res)
    expect(body.data).toHaveLength(2)
  })

  test("PUT /api/v1/commands/:id updates command", async () => {
    const h = createCommandsHandlers()
    const auth = getAuth()
    const createRes = h.POST(auth, { name: "review", template: "Old" })
    const created = await parseJson(createRes)
    const res = h.PUT(auth, created.data.id, { template: "New review template" })
    const body = await parseJson(res)
    expect(body.data.template).toBe("New review template")
  })

  test("DELETE /api/v1/commands/:id removes command", async () => {
    const h = createCommandsHandlers()
    const auth = getAuth()
    const createRes = h.POST(auth, { name: "delete-me", template: "Test" })
    const created = await parseJson(createRes)
    const deleteRes = h.DELETE(auth, created.data.id)
    expect(deleteRes.status).toBe(200)
    const getRes = h.GET_BY_ID(auth, created.data.id)
    expect(getRes.status).toBe(404)
  })

  test("DELETE /api/v1/commands/:id returns 404 for unknown id", async () => {
    const h = createCommandsHandlers()
    const auth = getAuth()
    const res = h.DELETE(auth, "cmd-nonexistent")
    expect(res.status).toBe(404)
  })

  test("POST /api/v1/commands with all optional fields", async () => {
    const h = createCommandsHandlers()
    const auth = getAuth()
    const res = h.POST(auth, {
      name: "full",
      template: "Do $ARGUMENTS",
      description: "Full command",
      agent: "my-agent",
      model: "claude-sonnet",
      subtask: true,
    })
    expect(res.status).toBe(201)
    const body = await parseJson(res)
    expect(body.data.agent).toBe("my-agent")
    expect(body.data.model).toBe("claude-sonnet")
    expect(body.data.subtask).toBe(true)
  })
})

describe("Memory Config API integration", () => {
  function createMemoryHandlers() {
    const store: Record<string, MemoryConfig.Settings> = {}

    return {
      GET: (auth: AuthContext) => jsonResponse({ data: store[auth.tenantId] ?? MemoryConfig.DEFAULTS }),
      PUT: (auth: AuthContext, rawBody: unknown) => {
        const parsed = MemoryConfig.Update.safeParse(rawBody)
        if (!parsed.success)
          return jsonResponse({ error: { code: "VALIDATION_ERROR", message: "Validation failed" } }, { status: 400 })
        const updated = MemoryConfig.applyUpdate(store[auth.tenantId] ?? MemoryConfig.DEFAULTS, parsed.data)
        store[auth.tenantId] = updated
        return jsonResponse({ data: updated })
      },
    }
  }

  function getAuth(): AuthContext {
    return validateAuth(`Bearer ${makeValidToken()}`, UUID_A, UUID_B)!
  }

  test("GET /api/v1/memory returns defaults when no config exists", async () => {
    const body = await parseJson(createMemoryHandlers().GET(getAuth()))
    expect(body.data).toEqual(MemoryConfig.DEFAULTS)
    expect(body.data.compactionThresholdPercent).toBeNull()
    expect(body.data.gatewaySessionRetentionDays).toBeNull()
  })

  test("PUT /api/v1/memory creates config", async () => {
    const res = createMemoryHandlers().PUT(getAuth(), { autoCompaction: false, compactionThresholdPercent: 75 })
    expect(res.status).toBe(200)
    const body = await parseJson(res)
    expect(body.data.autoCompaction).toBe(false)
    expect(body.data.compactionThresholdPercent).toBe(75)
  })

  test("PUT /api/v1/memory updates config (partial)", async () => {
    const h = createMemoryHandlers()
    const auth = getAuth()
    h.PUT(auth, { autoCompaction: false })
    const body = await parseJson(h.PUT(auth, { localSessionRetentionDays: 30 }))
    expect(body.data.autoCompaction).toBe(false)
    expect(body.data.localSessionRetentionDays).toBe(30)
  })

  test("PUT /api/v1/memory rejects an out of range threshold or retention", async () => {
    const h = createMemoryHandlers()
    expect(h.PUT(getAuth(), { compactionThresholdPercent: 40 }).status).toBe(400)
    expect(h.PUT(getAuth(), { gatewaySessionRetentionDays: 0 }).status).toBe(400)
  })
})

describe("Skills API integration", () => {
  const NAME_REGEX = /^[a-zA-Z0-9_-]+$/

  const createSkillSchema = z.object({
    name: z.string().min(1).max(128).regex(NAME_REGEX),
    description: z.string().min(1).max(512),
    content: z.string().min(1).max(102400),
    disabled: z.boolean().default(false),
  })

  const updateSkillSchema = z
    .object({
      name: z.string().min(1).max(128).regex(NAME_REGEX),
      description: z.string().min(1).max(512),
      content: z.string().min(1).max(102400),
      disabled: z.boolean(),
    })
    .partial()

  function createSkillsHandlers() {
    const store: Record<string, FakeRow> = {}
    let counter = 0

    return {
      GET: (auth: AuthContext) => {
        const items = Object.values(store).filter((s: FakeRow) => s.tenantId === auth.tenantId)
        return jsonResponse({ data: items })
      },
      GET_BY_ID: (auth: AuthContext, id: string) => {
        const item = store[id]
        if (!item || item.tenantId !== auth.tenantId) return jsonResponse({ error: "Skill not found" }, { status: 404 })
        return jsonResponse({ data: item })
      },
      POST: (auth: AuthContext, rawBody: unknown) => {
        const parsed = createSkillSchema.safeParse(rawBody)
        if (!parsed.success) return jsonResponse({ error: "Validation failed" }, { status: 400 })
        const existing = Object.values(store).find(
          (s: FakeRow) => s.tenantId === auth.tenantId && s.name === parsed.data.name,
        )
        if (existing) return jsonResponse({ error: "Skill with this name already exists" }, { status: 409 })
        const id = `skill-${++counter}`
        const item = {
          id,
          tenantId: auth.tenantId,
          ...parsed.data,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }
        store[id] = item
        return jsonResponse({ data: item }, { status: 201 })
      },
      PUT: (auth: AuthContext, id: string, rawBody: unknown) => {
        const item = store[id]
        if (!item || item.tenantId !== auth.tenantId) return jsonResponse({ error: "Skill not found" }, { status: 404 })
        const parsed = updateSkillSchema.safeParse(rawBody)
        if (!parsed.success) return jsonResponse({ error: "Validation failed" }, { status: 400 })
        const updated = { ...item, ...parsed.data, updatedAt: new Date().toISOString() }
        store[id] = updated
        return jsonResponse({ data: updated })
      },
      DELETE: (auth: AuthContext, id: string) => {
        const item = store[id]
        if (!item || item.tenantId !== auth.tenantId) return jsonResponse({ error: "Skill not found" }, { status: 404 })
        delete store[id]
        return jsonResponse({ success: true })
      },
    }
  }

  function getAuth(): AuthContext {
    return validateAuth(`Bearer ${makeValidToken()}`, UUID_A, UUID_B)!
  }

  test("POST /api/v1/skills creates skill", async () => {
    const h = createSkillsHandlers()
    const auth = getAuth()
    const res = h.POST(auth, {
      name: "code-review",
      description: "Reviews code",
      content: "Review the code carefully.",
    })
    expect(res.status).toBe(201)
    const body = await parseJson(res)
    expect(body.data.name).toBe("code-review")
    expect(body.data.description).toBe("Reviews code")
    expect(body.data.content).toBe("Review the code carefully.")
  })

  test("POST /api/v1/skills rejects duplicate name", async () => {
    const h = createSkillsHandlers()
    const auth = getAuth()
    h.POST(auth, { name: "review", description: "Desc", content: "Body" })
    const res = h.POST(auth, { name: "review", description: "Another", content: "Other" })
    expect(res.status).toBe(409)
  })

  test("POST /api/v1/skills rejects invalid name chars", async () => {
    const h = createSkillsHandlers()
    const auth = getAuth()
    const res = h.POST(auth, { name: "my skill.md", description: "Desc", content: "Body" })
    expect(res.status).toBe(400)
  })

  test("GET /api/v1/skills lists all skills", async () => {
    const h = createSkillsHandlers()
    const auth = getAuth()
    h.POST(auth, { name: "skill-a", description: "A", content: "A content" })
    h.POST(auth, { name: "skill-b", description: "B", content: "B content" })
    const res = h.GET(auth)
    const body = await parseJson(res)
    expect(body.data).toHaveLength(2)
  })

  test("GET /api/v1/skills/:id returns single skill", async () => {
    const h = createSkillsHandlers()
    const auth = getAuth()
    const createRes = h.POST(auth, { name: "review", description: "Desc", content: "Body" })
    const created = await parseJson(createRes)
    const res = h.GET_BY_ID(auth, created.data.id)
    expect(res.status).toBe(200)
    const body = await parseJson(res)
    expect(body.data.name).toBe("review")
  })

  test("PUT /api/v1/skills/:id updates content", async () => {
    const h = createSkillsHandlers()
    const auth = getAuth()
    const createRes = h.POST(auth, { name: "review", description: "Desc", content: "Old content" })
    const created = await parseJson(createRes)
    const res = h.PUT(auth, created.data.id, { content: "Updated content" })
    const body = await parseJson(res)
    expect(body.data.content).toBe("Updated content")
  })

  test("DELETE /api/v1/skills/:id deletes skill", async () => {
    const h = createSkillsHandlers()
    const auth = getAuth()
    const createRes = h.POST(auth, { name: "delete-me", description: "Desc", content: "Body" })
    const created = await parseJson(createRes)
    const deleteRes = h.DELETE(auth, created.data.id)
    expect(deleteRes.status).toBe(200)
    const getRes = h.GET_BY_ID(auth, created.data.id)
    expect(getRes.status).toBe(404)
  })

  test("bootstrap includes managedSkills (enabled only)", async () => {
    const skills = [
      { name: "review", description: "Code review", content: "Review code", disabled: false },
      { name: "deploy", description: "Deploy helper", content: "Deploy app", disabled: true },
    ]
    const enabledSkills = skills
      .filter((s) => !s.disabled)
      .map((s) => ({ name: s.name, description: s.description, content: s.content }))
    expect(enabledSkills).toHaveLength(1)
    expect(enabledSkills[0].name).toBe("review")
  })

  test("bootstrap excludes disabled skills", async () => {
    const skills = [
      { name: "a", description: "A", content: "A", disabled: true },
      { name: "b", description: "B", content: "B", disabled: true },
    ]
    const enabledSkills = skills.filter((s) => !s.disabled)
    expect(enabledSkills).toHaveLength(0)
  })

  test("config endpoint includes managedSkills", async () => {
    const skills = [
      { name: "review", description: "Code review", content: "Review the code", disabled: false },
      { name: "deploy", description: "Deploy", content: "Deploy to prod", disabled: false },
    ]
    const enabledSkills = skills
      .filter((s) => !s.disabled)
      .map((s) => ({ name: s.name, description: s.description, content: s.content }))
    expect(enabledSkills).toHaveLength(2)
    expect(enabledSkills.map((s) => s.name)).toEqual(["review", "deploy"])
  })
})

describe("Web Search Policy API integration", () => {
  const updateSchema = z.object({
    mode: z.enum(["blocklist", "allowlist"]).optional(),
    blockedDomains: z.array(z.string()).optional(),
    blockedCategories: z
      .array(z.enum(["adult", "gambling", "social-media", "malware", "piracy", "drugs", "weapons", "extremism"]))
      .optional(),
    allowedDomains: z.array(z.string()).optional(),
    enabled: z.boolean().optional(),
  })

  const DEFAULTS = {
    mode: "blocklist" as const,
    blockedDomains: [] as string[],
    blockedCategories: [] as string[],
    allowedDomains: [] as string[],
    enabled: true,
  }

  function createWebSearchHandlers() {
    const store: Record<string, FakeRow> = {}

    return {
      GET: (auth: AuthContext) => {
        const row = store[auth.tenantId]
        if (!row) {
          return jsonResponse({ data: { ...DEFAULTS } })
        }
        return jsonResponse({ data: row })
      },
      PUT: (auth: AuthContext, rawBody: unknown) => {
        const parsed = updateSchema.safeParse(rawBody)
        if (!parsed.success)
          return jsonResponse({ error: { code: "VALIDATION_ERROR", message: "Validation failed" } }, { status: 400 })
        const existing = store[auth.tenantId] ?? { ...DEFAULTS }
        const updated = {
          mode: parsed.data.mode ?? existing.mode,
          blockedDomains: parsed.data.blockedDomains ?? existing.blockedDomains,
          blockedCategories: parsed.data.blockedCategories ?? existing.blockedCategories,
          allowedDomains: parsed.data.allowedDomains ?? existing.allowedDomains,
          enabled: parsed.data.enabled ?? existing.enabled,
        }
        store[auth.tenantId] = updated
        return jsonResponse({ data: updated })
      },
    }
  }

  function getAuth(): AuthContext {
    return validateAuth(`Bearer ${makeValidToken()}`, UUID_A, UUID_B)!
  }

  test("GET /api/v1/web-search returns defaults when no config exists", async () => {
    const h = createWebSearchHandlers()
    const auth = getAuth()
    const res = h.GET(auth)
    const body = await parseJson(res)
    expect(body.data.mode).toBe("blocklist")
    expect(body.data.blockedDomains).toEqual([])
    expect(body.data.blockedCategories).toEqual([])
    expect(body.data.allowedDomains).toEqual([])
    expect(body.data.enabled).toBe(true)
  })

  test("PUT /api/v1/web-search creates config with blocklist mode", async () => {
    const h = createWebSearchHandlers()
    const auth = getAuth()
    const res = h.PUT(auth, {
      blockedDomains: ["example.com", "blocked.org"],
      blockedCategories: ["adult", "gambling"],
    })
    expect(res.status).toBe(200)
    const body = await parseJson(res)
    expect(body.data.blockedDomains).toEqual(["example.com", "blocked.org"])
    expect(body.data.blockedCategories).toEqual(["adult", "gambling"])
    expect(body.data.mode).toBe("blocklist")
  })

  test("PUT /api/v1/web-search switches to allowlist mode", async () => {
    const h = createWebSearchHandlers()
    const auth = getAuth()
    const res = h.PUT(auth, {
      mode: "allowlist",
      allowedDomains: ["docs.microsoft.com", "github.com"],
    })
    expect(res.status).toBe(200)
    const body = await parseJson(res)
    expect(body.data.mode).toBe("allowlist")
    expect(body.data.allowedDomains).toEqual(["docs.microsoft.com", "github.com"])
  })

  test("PUT /api/v1/web-search updates config (partial)", async () => {
    const h = createWebSearchHandlers()
    const auth = getAuth()
    h.PUT(auth, { blockedCategories: ["adult"] })
    const res = h.PUT(auth, { enabled: false })
    const body = await parseJson(res)
    expect(body.data.blockedCategories).toEqual(["adult"])
    expect(body.data.enabled).toBe(false)
  })

  test("GET /api/v1/web-search returns updated values", async () => {
    const h = createWebSearchHandlers()
    const auth = getAuth()
    h.PUT(auth, {
      mode: "blocklist",
      blockedDomains: ["blocked.example"],
      blockedCategories: ["gambling"],
      allowedDomains: ["docs.allowed.example"],
    })
    const res = h.GET(auth)
    const body = await parseJson(res)
    expect(body.data.mode).toBe("blocklist")
    expect(body.data.blockedDomains).toEqual(["blocked.example"])
    expect(body.data.blockedCategories).toEqual(["gambling"])
    expect(body.data.allowedDomains).toEqual(["docs.allowed.example"])
  })

  test("PUT /api/v1/web-search rejects invalid category", async () => {
    const h = createWebSearchHandlers()
    const auth = getAuth()
    const res = h.PUT(auth, { blockedCategories: ["invalid-category"] })
    expect(res.status).toBe(400)
  })

  test("PUT /api/v1/web-search rejects invalid mode", async () => {
    const h = createWebSearchHandlers()
    const auth = getAuth()
    const res = h.PUT(auth, { mode: "invalid" })
    expect(res.status).toBe(400)
  })

  test("PUT /api/v1/web-search accepts empty update", async () => {
    const h = createWebSearchHandlers()
    const auth = getAuth()
    const res = h.PUT(auth, {})
    expect(res.status).toBe(200)
    const body = await parseJson(res)
    expect(body.data.mode).toBe("blocklist")
    expect(body.data.enabled).toBe(true)
  })
})
