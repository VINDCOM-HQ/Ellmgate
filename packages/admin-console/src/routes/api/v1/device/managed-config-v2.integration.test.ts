import { afterAll, beforeAll, describe, expect, it, mock, setDefaultTimeout } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { eq, inArray, sql } from "drizzle-orm"
import { ManagedConfigV2 } from "@vindcom/platform-core/config/managed-config-v2"
import { DATABASE_FIXTURE_TIMEOUT_MS } from "../../../../lib/server/pg-test-timeouts.test-fixture"

const HOME_TENANT_ID = "7a1c0000-0000-4000-8000-00000000c201"
const FOREIGN_TENANT_ID = "7a1c0000-0000-4000-8000-00000000c299"
const HOME_USER_ID = "7a1c0000-0000-4000-8000-00000000c211"

function isDedicatedTestDatabase(): boolean {
  try {
    return /test/i.test(new URL(process.env.DATABASE_URL ?? "").pathname.replace(/^\//, ""))
  } catch {
    return false
  }
}

async function databaseReachable(): Promise<boolean> {
  try {
    const { db } = await import("#db")
    await db().execute(sql`SELECT 1`)
    return true
  } catch {
    return false
  }
}

const available = isDedicatedTestDatabase() && (await databaseReachable())

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => ({
    tenantId: HOME_TENANT_ID,
    userId: HOME_USER_ID,
    subjectSpace: "console" as const,
    email: "member@managed-config-v2.invalid",
    roles: [] as string[],
    session: null,
  }),
}))

setDefaultTimeout(DATABASE_FIXTURE_TIMEOUT_MS)

const bootstrapRoute = await import("./bootstrap/+server")
const configRoute = await import("./config/+server")

function event(path: string, method = "GET", headers: Record<string, string> = {}) {
  const request = new Request(`http://localhost${path}`, {
    method,
    headers: { Authorization: "Bearer mocked", ...headers },
  })
  return { request, url: new URL(request.url) } as never
}

type Body = ManagedConfigV2.Body

async function seedTenant(id: string, name: string) {
  const { db } = await import("#db")
  const { tenantTable } = await import("#schema")
  await db()
    .insert(tenantTable)
    .values({
      id,
      name,
      slug: `managed-config-v2-${id}`,
      entraDirectoryId: id,
      idpDirectoryId: id,
      auditSigningKeyEnc: await testAuditSigningKeyEnc(),
    })
}

describe.skipIf(!available)("managed config v2 on bootstrap, config GET and HEAD (real Postgres)", () => {
  beforeAll(async () => {
    const { db } = await import("#db")
    const schema = await import("#schema")
    await db()
      .delete(schema.tenantTable)
      .where(inArray(schema.tenantTable.id, [HOME_TENANT_ID, FOREIGN_TENANT_ID]))
    await seedTenant(HOME_TENANT_ID, "Managed Config V2 Home")
    await seedTenant(FOREIGN_TENANT_ID, "Managed Config V2 Foreign")
    await db()
      .update(schema.tenantTable)
      .set({
        defaultPersonaName: "reviewer",
        disabledNativeAgents: ["plan", "not-an-agent"],
        defaultAgents: { desktop: "helper", tui: "plan", webui: "build" },
      })
      .where(eq(schema.tenantTable.id, HOME_TENANT_ID))
    await db().insert(schema.userTable).values({
      id: HOME_USER_ID,
      tenantId: HOME_TENANT_ID,
      entraObjectId: HOME_USER_ID,
      idpUserId: HOME_USER_ID,
      email: "member@managed-config-v2.invalid",
      displayName: "Member",
    })
    await db()
      .insert(schema.agentPersonaTable)
      .values([
        {
          tenantId: HOME_TENANT_ID,
          name: "reviewer",
          mode: "primary",
          prompt: "Review the change set.",
          permission: { edit: "deny", bash: { "git push *": "ask" } },
        },
        { tenantId: HOME_TENANT_ID, name: "helper", mode: "all", prompt: "Help." },
        { tenantId: FOREIGN_TENANT_ID, name: "foreign-persona", mode: "primary", prompt: "Foreign." },
      ])
    await db()
      .insert(schema.managedCommandTable)
      .values([
        { tenantId: HOME_TENANT_ID, name: "review", template: "Review $ARGUMENTS", agent: "reviewer", subtask: true },
        { tenantId: HOME_TENANT_ID, name: "ghost", template: "Run", agent: "ghost" },
        { tenantId: FOREIGN_TENANT_ID, name: "foreign-command", template: "Foreign" },
      ])
    await db()
      .insert(schema.mcpServerTable)
      .values({ tenantId: HOME_TENANT_ID, name: "tickets", url: "https://mcp.example.test/tickets" })
    await db()
      .insert(schema.policyTable)
      .values({
        tenantId: HOME_TENANT_ID,
        name: "Ask before pushing",
        type: "tool",
        rules: [
          { permission: "bash", pattern: "git push *", action: "ask" },
          { permission: "bash", pattern: "*", action: "not-an-action" },
        ],
        roleIds: [],
        priority: 0,
        enabled: true,
      })
  })

  afterAll(async () => {
    const { db } = await import("#db")
    const { tenantTable } = await import("#schema")
    await db()
      .delete(tenantTable)
      .where(inArray(tenantTable.id, [HOME_TENANT_ID, FOREIGN_TENANT_ID]))
  })

  it("bootstrap, config GET and HEAD send one v2 body and one ETag", async () => {
    const bootstrap = await bootstrapRoute.POST(event("/api/v1/device/bootstrap"))
    const config = await configRoute.GET(event("/api/v1/device/config"))
    const head = await configRoute.HEAD(event("/api/v1/device/config", "HEAD"))
    expect([bootstrap.status, config.status, head.status]).toEqual([200, 200, 200])
    const bootstrapBody = (await bootstrap.json()) as { config: Body; tenant: Record<string, unknown> }
    const configBody = (await config.json()) as Body
    expect(bootstrapBody.config).toEqual(configBody)
    expect(ManagedConfigV2.parse(configBody).success).toBe(true)
    expect(ManagedConfigV2.parseBootstrap(bootstrapBody).success).toBe(true)
    const etag = config.headers.get("etag")
    expect(etag).toBeTruthy()
    expect(bootstrap.headers.get("etag")).toBe(etag)
    expect(head.headers.get("etag")).toBe(etag)
    for (const response of [bootstrap, config]) {
      expect(response.headers.get("x-config-signature")).toBeNull()
    }
    expect(bootstrapBody.tenant).not.toHaveProperty("configSigningKey")
    expect(bootstrapBody.tenant).not.toHaveProperty("defaultPersonaName")
  })

  it("applies the v2 renames and the managed agent controls", async () => {
    const body = (await (await configRoute.GET(event("/api/v1/device/config"))).json()) as Body
    expect(body.formatVersion).toBe(2)
    for (const retired of ManagedConfigV2.RETIRED_KEYS) expect(body).not.toHaveProperty(retired)
    const reviewer = body.personas.find((entry) => entry.name === "reviewer")
    expect(reviewer?.role).toBe("primary")
    expect(reviewer?.permissions).toHaveLength(2)
    expect(reviewer?.permissions).toContainEqual({ permission: "edit", pattern: "*", action: "deny" })
    expect(reviewer?.permissions).toContainEqual({ permission: "bash", pattern: "git push *", action: "ask" })
    expect(body.personas.find((entry) => entry.name === "helper")?.role).toBe("any")
    expect(body.defaultAgents).toEqual({ desktop: "helper", webui: "build", fallback: "reviewer" })
    expect(body.disabledNativeAgents).toEqual(["plan"])
    expect(body.commands).toContainEqual({
      name: "review",
      prompt: "Review $ARGUMENTS",
      agent: "reviewer",
      runAsSubagent: true,
    })
    expect(body.commands.find((entry) => entry.name === "ghost")).not.toHaveProperty("agent")
    expect(body.mcpServers).toEqual([
      expect.objectContaining({ name: "tickets", transport: "http", url: "https://mcp.example.test/tickets" }),
    ])
    expect(body.toolPermissions).toContainEqual({
      ruleId: expect.any(String),
      permission: "bash",
      pattern: "git push *",
      action: "ask",
    })
    expect(new Set(body.toolPermissions.map((rule) => rule.ruleId)).size).toBe(body.toolPermissions.length)
    expect(body.toolPermissions.some((rule) => rule.pattern === "*" && rule.permission === "bash")).toBe(false)
    expect(body.extensions).toEqual({})
  })

  it("never leaks another tenant's personas or commands (foreign-tenant negative control)", async () => {
    const text = await (await configRoute.GET(event("/api/v1/device/config?tenantId=" + FOREIGN_TENANT_ID))).text()
    expect(text).not.toContain("foreign-persona")
    expect(text).not.toContain("foreign-command")
  })

  it("answers 304 to GET and HEAD when the agent holds the current ETag", async () => {
    const etag = (await configRoute.HEAD(event("/api/v1/device/config", "HEAD"))).headers.get("etag") ?? ""
    const conditional = { "If-None-Match": etag }
    expect((await configRoute.GET(event("/api/v1/device/config", "GET", conditional))).status).toBe(304)
    expect((await configRoute.HEAD(event("/api/v1/device/config", "HEAD", conditional))).status).toBe(304)
  })

  it("refuses an invalid hostname parameter with 400", async () => {
    const hostname = `?hostname=${encodeURIComponent("bad host/../x")}`
    const config = await configRoute.GET(event(`/api/v1/device/config${hostname}`))
    expect(config.status).toBe(400)
    const bootstrap = await bootstrapRoute.POST(event(`/api/v1/device/bootstrap${hostname}`, "POST"))
    expect(bootstrap.status).toBe(400)
  })
})
