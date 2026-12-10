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
import { PolicyCapabilities } from "@vindcom/platform-core/schemas/policy-capabilities"

const access = createAccessSimulator()
const HOME_POLICY = "e1000000-0000-4000-8000-000000000011"
const FILTER_POLICY = "e1000000-0000-4000-8000-000000000012"
const FOREIGN_POLICY = "e9000000-0000-4000-8000-000000000019"

const fake = createFakeDb({
  policy: [
    {
      id: HOME_POLICY,
      tenantId: HOME_TENANT_ID,
      name: "Home",
      type: "tool",
      rules: [],
      controls: [],
      onBlock: "inherit",
      roleIds: [],
      userIds: [],
      priority: 0,
      enabled: true,
    },
    {
      id: FILTER_POLICY,
      tenantId: HOME_TENANT_ID,
      name: "Filter",
      type: "content_filter",
      rules: [{ pattern: "secret" }],
      controls: [],
      onBlock: "inherit",
      roleIds: [],
      userIds: [],
      priority: 0,
      enabled: true,
    },
    {
      id: "e1000000-0000-4000-8000-000000000013",
      tenantId: HOME_TENANT_ID,
      name: "Second",
      type: "file",
      rules: [],
      controls: [],
      onBlock: "inherit",
      roleIds: [],
      userIds: [],
      priority: 5,
      enabled: true,
    },
    {
      id: FOREIGN_POLICY,
      tenantId: FOREIGN_TENANT_ID,
      name: "Foreign",
      type: "tool",
      rules: [],
      controls: [],
      roleIds: [],
      priority: 0,
    },
  ],
})

const audits: Record<string, unknown>[] = []

mock.module("#db", () => ({ db: fake.db, withTenantDbTransaction: fake.withTenantDbTransaction }))
import * as actualAuth from "#lib/server/auth.ts"
mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, status: number, options: Record<string, unknown>) => {
    audits.push({ status, ...options })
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
  collection.POST({ request: request("POST", { name: "Controls", type: "tool", ...body }) } as never)

const update = (id: string, body: unknown) =>
  single.PATCH({ request: request("PATCH", body, `/api/v1/policies/${id}`), params: { id } } as never)

const writes = (op: "insert" | "update") => fake.writes.filter((write) => write.op === op && write.table === "policy")

const control = (id: string) => PolicyCapabilities.newControl(id)

describe("organisation controls on the policy routes", () => {
  beforeEach(() => {
    access.signIn(adminPrincipal())
    fake.writes.length = 0
    audits.length = 0
  })

  it("stores the controls and the block choice and records the changed field names", async () => {
    const controls = [control("read_only"), { ...control("protect_sensitive_files"), params: { groups: ["env"] } }]
    const response = await create({ controls, onBlock: "end_turn" })
    expect(response.status).toBe(201)
    expect(writes("insert")[0]?.values).toMatchObject({ controls, onBlock: "end_turn" })
    const details = audits[0]?.details as { change: { fields: string[] } }
    expect(details.change.fields).toContain("controls")
    expect(details.change.fields).toContain("onBlock")
  })

  it("defaults a new policy to no controls and the deployment's block setting", async () => {
    expect((await create({})).status).toBe(201)
    expect(writes("insert")[0]?.values).toMatchObject({ controls: [], onBlock: "inherit" })
  })

  it("refuses an unknown control, a repeated control, a foreign parameter or a version from the future", async () => {
    for (const controls of [
      [{ id: "no_everything", version: 1, params: {} }],
      [control("no_delete"), control("no_delete")],
      [{ ...control("no_shell"), params: { groups: ["env"] } }],
      [{ ...control("protect_sensitive_files"), params: { groups: ["passwords"] } }],
      [{ ...control("protect_sensitive_files"), params: {} }],
      [{ ...control("no_delete"), version: 99 }],
      [{ ...control("no_delete"), stray: true }],
      [{ ...control("no_delete"), params: { trustedPrograms: [{ name: "rm; curl", pathGlob: "/bin/rm" }] } }],
    ]) {
      expect((await create({ controls })).status).toBe(400)
    }
    expect(writes("insert")).toEqual([])
  })

  it("refuses an unknown block choice", async () => {
    expect((await create({ onBlock: "stop" })).status).toBe(400)
    expect((await update(HOME_POLICY, { onBlock: "kill" })).status).toBe(400)
    expect(fake.writes).toEqual([])
  })

  it("keeps controls off content filter and attachment policies", async () => {
    expect((await create({ type: "content_filter", rules: [{ pattern: "x" }], controls: [control("no_shell")] })).status).toBe(
      400,
    )
    expect((await update(FILTER_POLICY, { controls: [control("no_shell")] })).status).toBe(400)
    expect(fake.writes).toEqual([])
  })

  it("updates controls on the tenant's own policy and names only what changed", async () => {
    const response = await update(HOME_POLICY, { controls: [control("block_network")], onBlock: "inherit" })
    expect(response.status).toBe(200)
    expect(writes("update")[0]?.values).toEqual({ controls: [control("block_network")], onBlock: "inherit" })
    expect((audits[0]?.details as { change: { fields: string[] } }).change.fields).toEqual(["controls"])
  })

  it("refuses a priority another rule policy holds with 409 and a free suggestion", async () => {
    const response = await create({ priority: 5 })
    expect(response.status).toBe(409)
    expect((await response.json()).error).toMatchObject({
      code: "policy_priority_taken",
      details: { priority: 5, suggestedPriority: 6 },
    })
    expect((await update(HOME_POLICY, { priority: 5 })).status).toBe(409)
    expect(fake.writes).toEqual([])
  })

  it("gives a new policy the next free priority and lets a policy keep its own", async () => {
    expect((await create({})).status).toBe(201)
    expect(writes("insert")[0]?.values).toMatchObject({ priority: 6 })
    expect((await update(HOME_POLICY, { priority: 0, name: "Same" })).status).toBe(200)
  })

  it("returns 401 unauthenticated and 403 without the security role", async () => {
    access.signOut()
    expect((await create({ controls: [control("no_shell")] })).status).toBe(401)
    access.signIn(principal())
    expect((await create({ controls: [control("no_shell")] })).status).toBe(403)
    expect((await update(HOME_POLICY, { controls: [] })).status).toBe(403)
    expect(fake.writes).toEqual([])
  })

  it("requires the CSRF token for state changes", () => {
    expect(requiresCsrfCheck("/api/v1/policies", "POST")).toBe(true)
    expect(requiresCsrfCheck(`/api/v1/policies/${HOME_POLICY}`, "PATCH")).toBe(true)
  })

  it("never lets a policy response be cached", async () => {
    const created = await create({})
    expect(created.status).toBe(201)
    expect(created.headers.get("Cache-Control")).toBe("no-store")
    const updated = await update(HOME_POLICY, { name: "Renamed" })
    expect(updated.status).toBe(200)
    expect(updated.headers.get("Cache-Control")).toBe("no-store")
    const missing = await update(FOREIGN_POLICY, { name: "Renamed" })
    expect(missing.status).toBe(404)
    expect(missing.headers.get("Cache-Control")).toBe("no-store")
    const listed = await collection.GET({
      request: new Request("http://localhost/api/v1/policies", { method: "GET" }),
      url: new URL("http://localhost/api/v1/policies"),
    } as never)
    expect(listed.headers.get("Cache-Control")).toBe("no-store")
    const read = await single.GET({
      request: new Request(`http://localhost/api/v1/policies/${HOME_POLICY}`, { method: "GET" }),
      params: { id: HOME_POLICY },
    } as never)
    expect(read.headers.get("Cache-Control")).toBe("no-store")
  })

  it("cannot change another tenant's controls (IDOR)", async () => {
    expect((await update(FOREIGN_POLICY, { controls: [control("no_shell")] })).status).toBe(404)
    expect(writes("update")).toEqual([])
    await update(HOME_POLICY, { onBlock: "continue" })
    expect(equalityFilters(writes("update")[0]?.condition)).toContainEqual({ key: "tenantId", value: HOME_TENANT_ID })
  })
})
