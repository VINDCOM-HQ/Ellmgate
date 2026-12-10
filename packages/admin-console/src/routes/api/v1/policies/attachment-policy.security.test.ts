import { beforeEach, describe, expect, it, mock } from "bun:test"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  createFakeDb,
  equalityFilters,
  principal,
} from "#lib/server/route-access.test-fixture.ts"

const access = createAccessSimulator()
const HOME_ATTACHMENT = "e1000000-0000-4000-8000-0000000000a1"
const HOME_TOOL = "e1000000-0000-4000-8000-0000000000a2"
const FOREIGN_ATTACHMENT = "e9000000-0000-4000-8000-0000000000a9"
const MIB = 1024 * 1024

const storedRule = {
  allowAttachments: true,
  maxFileBytes: 10 * MIB,
  maxTotalBytes: 30 * MIB,
  maxFileCount: 10,
  allowedMimeTypes: [],
}

const fake = createFakeDb({
  policy: [
    {
      id: HOME_ATTACHMENT,
      tenantId: HOME_TENANT_ID,
      name: "Attachments",
      type: "attachment",
      rules: [storedRule],
      roleIds: [],
      userIds: [],
      priority: 0,
      enabled: true,
    },
    {
      id: HOME_TOOL,
      tenantId: HOME_TENANT_ID,
      name: "Tools",
      type: "tool",
      rules: [{ permission: "bash", pattern: "*", action: "deny" }],
      roleIds: ["c1000000-0000-4000-8000-000000000001"],
      userIds: [],
      priority: 0,
      enabled: true,
    },
    {
      id: FOREIGN_ATTACHMENT,
      tenantId: FOREIGN_TENANT_ID,
      name: "Foreign",
      type: "attachment",
      rules: [storedRule],
      roleIds: [],
      userIds: [],
      priority: 0,
      enabled: true,
    },
  ],
})

const auditCalls: unknown[] = []
mock.module("#db", () => ({ db: fake.db, withTenantDbTransaction: fake.withTenantDbTransaction }))
import * as actualAuth from "#lib/server/auth.ts"
mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (...args: unknown[]) => {
    auditCalls.push(args)
  },
}))
mock.module("#lib/server/config-publisher.ts", () => ({ ConfigPublisher: { publishConfigChanged: () => {} } }))

const collection = await import("./+server")
const single = await import("./[id]/+server")
const { requiresCsrfCheck } = await import("#lib/server/request-path.ts")

const request = (method: string, body: unknown, path = "/api/v1/policies") =>
  new Request(`http://localhost${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })

const create = (body: Record<string, unknown>) =>
  collection.POST({ request: request("POST", { name: "Attachments", type: "attachment", ...body }) } as never)

const update = (id: string, body: unknown) =>
  single.PATCH({ request: request("PATCH", body, `/api/v1/policies/${id}`), params: { id } } as never)

const writes = (op: "insert" | "update") => fake.writes.filter((write) => write.op === op && write.table === "policy")

const issueMessages = async (response: Response): Promise<string[]> => {
  const payload = (await response.json()) as { error?: { details?: { issues?: { message: string }[] } } }
  return (payload.error?.details?.issues ?? []).map((issue) => issue.message)
}

describe("attachment policies on the policy routes", () => {
  beforeEach(() => {
    access.signIn(adminPrincipal())
    fake.writes.length = 0
    auditCalls.length = 0
  })

  it("creates an attachment policy and stores one parsed rule", async () => {
    const response = await create({
      rules: [
        {
          allowAttachments: false,
          maxFileBytes: MIB,
          maxTotalBytes: 2 * MIB,
          maxFileCount: 2,
          allowedMimeTypes: ["Image/PNG"],
        },
      ],
    })
    expect(response.status).toBe(201)
    const values = writes("insert")[0]?.values as { type: string; rules: unknown[] }
    expect(values.type).toBe("attachment")
    expect(values.rules).toEqual([
      {
        allowAttachments: false,
        maxFileBytes: MIB,
        maxTotalBytes: 2 * MIB,
        maxFileCount: 2,
        allowedMimeTypes: ["image/png"],
      },
    ])
    expect(auditCalls).toHaveLength(1)
  })

  it("fills the gateway defaults for omitted fields", async () => {
    expect((await create({ rules: [{ maxFileCount: 3 }] })).status).toBe(201)
    expect((writes("insert")[0]?.values as { rules: unknown[] }).rules).toEqual([{ ...storedRule, maxFileCount: 3 }])
  })

  it.each([
    [[]],
    [[storedRule, storedRule]],
    [[{ ...storedRule, maxFileBytes: 11 * MIB }]],
    [[{ ...storedRule, maxTotalBytes: 31 * MIB }]],
    [[{ ...storedRule, maxFileCount: 0 }]],
    [[{ ...storedRule, maxFileBytes: 5 * MIB, maxTotalBytes: 4 * MIB }]],
    [[{ ...storedRule, allowedMimeTypes: ["image/*"] }]],
    [[{ ...storedRule, allowedMimeTypes: ["application/zip"] }]],
    [[{ ...storedRule, stray: true }]],
    [[{ permission: "bash", pattern: "*", action: "deny" }]],
  ])("refuses rules %j and stores nothing", async (rules) => {
    expect((await create({ rules })).status).toBe(400)
    expect(writes("insert")).toEqual([])
    expect(auditCalls).toEqual([])
  })

  it("refuses role or user targets because the policy applies to the whole deployment", async () => {
    const response = await create({ rules: [storedRule], roleIds: ["c1000000-0000-4000-8000-000000000001"] })
    expect(response.status).toBe(400)
    expect(await issueMessages(response)).toEqual([
      "An attachment policy applies to the whole deployment, so it cannot target roles or users",
    ])
    expect(writes("insert")).toEqual([])
  })

  it("refuses attachment-shaped rules on other policy types", async () => {
    const response = await collection.POST({
      request: request("POST", { name: "Tools", type: "tool", rules: [storedRule] }),
    } as never)
    expect(response.status).toBe(400)
    expect(writes("insert")).toEqual([])
  })

  it("validates the rule on update", async () => {
    expect((await update(HOME_ATTACHMENT, { rules: [{ ...storedRule, maxFileCount: 99 }] })).status).toBe(400)
    expect(writes("update")).toEqual([])
    expect((await update(HOME_ATTACHMENT, { rules: [{ ...storedRule, maxFileCount: 4 }] })).status).toBe(200)
    expect((writes("update")[0]?.values as { rules: unknown[] }).rules).toEqual([{ ...storedRule, maxFileCount: 4 }])
  })

  it("refuses a type change that would leave rules of another kind under the attachment type", async () => {
    expect((await update(HOME_TOOL, { type: "attachment" })).status).toBe(400)
    expect((await update(HOME_ATTACHMENT, { type: "tool" })).status).toBe(400)
    expect(writes("update")).toEqual([])
  })

  it("refuses targets added to a stored attachment policy", async () => {
    const response = await update(HOME_ATTACHMENT, { userIds: ["b2000000-0000-4000-8000-000000000002"] })
    expect(response.status).toBe(400)
    expect(writes("update")).toEqual([])
  })

  it("lets a stored attachment policy be toggled without resending its rule", async () => {
    expect((await update(HOME_ATTACHMENT, { enabled: false })).status).toBe(200)
    expect(writes("update")[0]?.values).toEqual({ enabled: false })
  })

  it("returns 401 unauthenticated and 403 without manage_security", async () => {
    access.signOut()
    expect((await create({ rules: [storedRule] })).status).toBe(401)
    access.signIn(principal())
    expect((await create({ rules: [storedRule] })).status).toBe(403)
    expect((await update(HOME_ATTACHMENT, { rules: [storedRule] })).status).toBe(403)
    expect(fake.writes).toEqual([])
  })

  it("requires the CSRF token for state changes", () => {
    expect(requiresCsrfCheck("/api/v1/policies", "POST")).toBe(true)
    expect(requiresCsrfCheck(`/api/v1/policies/${HOME_ATTACHMENT}`, "PATCH")).toBe(true)
    expect(requiresCsrfCheck(`/api/v1/policies/${HOME_ATTACHMENT}`, "DELETE")).toBe(true)
  })

  it("cannot change another tenant's attachment policy (IDOR)", async () => {
    const response = await update(FOREIGN_ATTACHMENT, { rules: [{ ...storedRule, maxFileCount: 1 }] })
    expect(response.status).toBe(404)
    expect(writes("update")).toEqual([])
    await update(HOME_ATTACHMENT, { name: "Renamed" })
    expect(equalityFilters(writes("update")[0]?.condition)).toContainEqual({ key: "tenantId", value: HOME_TENANT_ID })
  })
})
