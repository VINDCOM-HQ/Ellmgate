import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomBytes, randomUUID } from "node:crypto"
import { copyFile, readdir, readFile } from "node:fs/promises"
import { createScratchDir, removeScratchDir, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { join } from "node:path"
import postgres from "postgres"
import { SessionExport } from "@vindcom/platform-core/schemas/session-export"
import { SessionExportApi } from "@vindcom/platform-core/schemas/session-export-api"
import { ManagedConfigSections } from "@vindcom/platform-core/config/managed-config-v2-sections"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { runMigrations } from "../../../../scripts/run-migrations"
import * as actualEnv from "#runtime-env"
import * as actualLoader from "#lib/server/enterprise-loader.ts"
import * as actualLicense from "#lib/server/license-features.ts"
import * as actualAuth from "#lib/server/auth.ts"

const migrationsDir = join(import.meta.dir, "../../../../migrations")
const fixtures = join(import.meta.dir, "../../../../../platform-core/src/schemas/session-export-fixtures")
const scratchDatabase = `admin_console_test_session_export_routes_${randomBytes(6).toString("hex")}`
const SERVICE_TOKEN = "svc-token-for-tests-only-0123456789"
const SECRET = "sk-proj-abcdefghijklmnopqrstuvwxyz012345"
const CSRF = "csrf-test-token"

function configuredUrl(): URL | undefined {
  try {
    return new URL(process.env.DATABASE_URL ?? "")
  } catch {
    return undefined
  }
}

function databaseUrl(name: string): string {
  const url = configuredUrl()
  if (!url) throw new Error("DATABASE_URL is not configured")
  url.pathname = `/${name}`
  return url.toString()
}

async function serverReachable(): Promise<boolean> {
  const url = configuredUrl()
  if (!url || !/test/i.test(url.pathname) || !["localhost", "127.0.0.1"].includes(url.hostname)) return false
  const sql = postgres(databaseUrl("postgres"), { max: 1, connect_timeout: 3 })
  try {
    await sql`SELECT 1`
    return true
  } catch {
    return false
  } finally {
    await sql.end()
  }
}

const available = await serverReachable()
if (!available)
  console.warn("[session-export routes postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")
const scratchUrl = available ? databaseUrl(scratchDatabase) : ""

type Identity = {
  tenantId: string
  userId: string
  subjectSpace: "idp"
  email: string
  roles: string[]
  cookie: boolean
}
const state: { who: Identity | null; enterprise: boolean } = { who: null, enterprise: false }

mock.module("#runtime-env", () => ({
  ...actualEnv,
  env: () => ({ ENCRYPTION_KEY: "k".repeat(48), GATEWAY_TO_CONSOLE_TOKEN: SERVICE_TOKEN }),
}))
mock.module("#lib/server/redis.ts", () => ({ getCommandClient: async () => null }))
mock.module("#lib/server/config-publisher.ts", () => ({ ConfigPublisher: { publishConfigChanged: async () => {} } }))
mock.module("#lib/server/license-features.ts", () => ({
  ...actualLicense,
  getEffectiveLicenseContext: async () => ({ licensed: true, tier: state.enterprise ? "enterprise" : "community" }),
  hasLicenseFeature: () => state.enterprise,
}))
mock.module("#lib/server/enterprise-loader.ts", () => ({
  ...actualLoader,
  loadEnterpriseScanners: async () => {
    if (!state.enterprise) throw new ApiError(403, "enterprise")
    const pattern = () => /\b\d{3}-\d{2}-\d{4}\b/g
    const detector = {
      scan: (text: string) => {
        const matches = [...text.matchAll(pattern())]
        return { found: matches.length > 0, matches }
      },
      redact: (text: string) => text.replace(pattern(), "[PII]"),
    }
    return {
      PiiDetector: detector,
      PciDetector: { scan: () => ({ found: false, matches: [] }), redact: (t: string) => t },
    }
  },
}))
mock.module("#lib/server/auth.ts", () => {
  const authenticate = async () => {
    if (!state.who) throw new ApiError(401, "Authentication required")
    const { cookie, ...rest } = state.who
    return { ...rest, session: cookie ? { csrfToken: CSRF } : null }
  }
  return {
    ...actualAuth,
    requireAuth: authenticate,
    requireRole: async (_request: Request, permission: string | readonly string[]) => {
      const auth = await authenticate()
      const required = typeof permission === "string" ? [permission] : permission
      if (required.includes("manage_platform") && !auth.roles.includes("admins")) {
        throw new ApiError(403, "Insufficient permissions")
      }
      return auth
    },
    validateCsrf: (request: Request, session: { csrfToken: string }) => {
      if (request.method === "GET") return
      if (request.headers.get("x-csrf-token") !== session.csrfToken) throw new ApiError(403, "CSRF validation failed")
    },
  }
})

const TENANT_A = randomUUID()
const TENANT_B = randomUUID()
mock.module("#lib/server/gateway-tenant.ts", () => ({
  gatewayDeploymentTenantId: async () => TENANT_A,
}))

const ids = {
  owner: randomUUID(),
  alice: randomUUID(),
  bob: randomUUID(),
  carol: randomUUID(),
  mallory: randomUUID(),
  admin: randomUUID(),
  foreign: randomUUID(),
  roleAdmin: randomUUID(),
  roleEng: randomUUID(),
  roleSupport: randomUUID(),
  deptRoot: randomUUID(),
  deptChild: randomUUID(),
}

const people = {
  owner: {
    tenantId: TENANT_A,
    userId: "owner",
    subjectSpace: "idp",
    email: "owner@example.test",
    roles: [],
    cookie: true,
  },
  alice: {
    tenantId: TENANT_A,
    userId: "alice",
    subjectSpace: "idp",
    email: "alice@example.test",
    roles: [],
    cookie: false,
  },
  bob: { tenantId: TENANT_A, userId: "bob", subjectSpace: "idp", email: "bob@example.test", roles: [], cookie: false },
  carol: {
    tenantId: TENANT_A,
    userId: "carol",
    subjectSpace: "idp",
    email: "carol@example.test",
    roles: ["eng"],
    cookie: false,
  },
  mallory: {
    tenantId: TENANT_A,
    userId: "mallory",
    subjectSpace: "idp",
    email: "mallory@example.test",
    roles: [],
    cookie: true,
  },
  admin: {
    tenantId: TENANT_A,
    userId: "admin",
    subjectSpace: "idp",
    email: "admin@example.test",
    roles: ["admins"],
    cookie: true,
  },
  foreign: {
    tenantId: TENANT_B,
    userId: "foreign",
    subjectSpace: "idp",
    email: "foreign@example.test",
    roles: ["admins"],
    cookie: false,
  },
} satisfies Record<string, Identity>

const full = JSON.parse(await readFile(join(fixtures, "valid/full.json"), "utf8")) as SessionExport.Bundle

let sql: postgres.Sql
let routes: Awaited<ReturnType<typeof loadRoutes>>
const stagedDirs: ScratchDir[] = []

async function loadRoutes() {
  const base = "../../../routes/api/v1"
  const internal = "../../../routes/internal/v1/gateway"
  return {
    root: await import(`${base}/session-exports/+server`),
    byId: await import(`${base}/session-exports/[id]/+server`),
    content: await import(`${base}/session-exports/[id]/content/+server`),
    revoke: await import(`${base}/session-exports/[id]/revocation/+server`),
    hold: await import(`${base}/session-exports/[id]/legal-hold/+server`),
    candidates: await import(`${base}/session-export-audience/+server`),
    policy: await import(`${base}/session-export-policy/+server`),
    gwRoot: await import(`${internal}/session-exports/+server`),
    gwById: await import(`${internal}/session-exports/[id]/+server`),
    gwAccessCheck: await import(`${internal}/session-exports/[id]/access-checks/+server`),
    gwAudience: await import(`${internal}/session-exports/[id]/audience/+server`),
    purge: await import("./purge"),
    limits: await import("./limits"),
  }
}

type Handler = (event: never) => Promise<Response>

async function call(
  handler: Handler,
  method: string,
  path: string,
  options: { body?: BodyInit; type?: string; csrf?: boolean; headers?: Record<string, string>; params?: object } = {},
) {
  const headers: Record<string, string> = { ...(options.headers ?? {}) }
  if (options.type) headers["content-type"] = options.type
  if (options.csrf !== false) headers["x-csrf-token"] = CSRF
  const request = new Request(`http://console.test${path}`, {
    method,
    headers,
    body: options.body,
    duplex: "half",
  } as RequestInit)
  const response = await handler({ request, url: new URL(request.url), params: options.params ?? {} } as never)
  const text = await response.text()
  return { status: response.status, headers: response.headers, json: text ? JSON.parse(text) : null }
}

function as(who: Identity | null) {
  state.who = who
}

function share(audience: Partial<SessionExport.Audience> = {}, extra: Record<string, unknown> = {}) {
  return { audience: { users: [], roles: [], departments: [], access: "view", ...audience }, ...extra }
}

async function upload(bundle: unknown, shareOptions: unknown = share(), headers: Record<string, string> = {}) {
  return call(routes.root.POST, "POST", "/api/v1/session-exports", {
    body: JSON.stringify({ bundle, share: shareOptions }),
    type: SessionExport.MEDIA_TYPE,
    headers,
  })
}

const detail = (id: string) => call(routes.byId.GET, "GET", `/api/v1/session-exports/${id}`, { params: { id } })
const content = (id: string) =>
  call(routes.content.GET, "GET", `/api/v1/session-exports/${id}/content`, { params: { id } })
const list = (scope: string) => call(routes.root.GET, "GET", `/api/v1/session-exports?scope=${scope}`)

async function auditActions(exportId?: string): Promise<string[]> {
  const rows = exportId
    ? await sql`SELECT action FROM audit_trail WHERE resource = 'session_export' AND resource_id = ${exportId} ORDER BY created_at, id`
    : await sql`SELECT action FROM audit_trail WHERE resource = 'session_export' ORDER BY created_at, id`
  return rows.map((row) => String(row.action))
}

async function seed(): Promise<void> {
  for (const [id, dir] of [
    [TENANT_A, "dir-a"],
    [TENANT_B, "dir-b"],
  ] as const) {
    await sql`INSERT INTO tenant (id, name, slug, entra_directory_id, idp_directory_id, audit_signing_key_enc) VALUES (${id}, ${dir}, ${dir}, ${id}, ${dir}, ${await testAuditSigningKeyEnc()})`
  }
  for (const [key, person] of Object.entries(people)) {
    const id = ids[key as keyof typeof ids]
    await sql`
      INSERT INTO "user" (id, tenant_id, entra_object_id, idp_user_id, email, display_name)
      VALUES (${id}, ${person.tenantId}, ${person.userId}, ${person.userId}, ${person.email}, ${key})
    `
  }
  await sql`
    INSERT INTO role (id, tenant_id, name, idp_group_ids, permissions) VALUES
      (${ids.roleAdmin}, ${TENANT_A}, 'Admins', '["admins"]', '{"console_access": true, "manage_platform": true, "view_observability_content": true}'),
      (${ids.roleEng}, ${TENANT_A}, 'Engineering', '["eng"]', '{}'),
      (${ids.roleSupport}, ${TENANT_A}, 'Support', '["support"]', '{}')
  `
  await sql`
    INSERT INTO role (tenant_id, name, idp_group_ids, permissions) VALUES (${TENANT_B}, 'Admins', '["admins", "foreign-admins"]', '{"console_access": true, "manage_platform": true, "view_observability_content": true}')
  `
  await sql`
    INSERT INTO department (id, tenant_id, name, code, cost_centre, path) VALUES
      (${ids.deptRoot}, ${TENANT_A}, 'Root', 'ROOT', 'CC1', ${`/${ids.deptRoot}`}),
      (${ids.deptChild}, ${TENANT_A}, 'Child', 'CHILD', 'CC2', ${`/${ids.deptRoot}/${ids.deptChild}`})
  `
  await sql`
    INSERT INTO user_department_membership (tenant_id, user_id, department_id, effective_from)
    VALUES (${TENANT_A}, ${ids.bob}, ${ids.deptChild}, now() - interval '1 day')
  `
}

describe.skipIf(!available)("session exports API on real PostgreSQL", () => {
  beforeAll(async () => {
    const admin = postgres(databaseUrl("postgres"), { max: 1 })
    try {
      await admin.unsafe(`CREATE DATABASE "${scratchDatabase}"`)
    } finally {
      await admin.end()
    }
    const scratch = await createScratchDir("ellmgate-session-export-routes")
    stagedDirs.push(scratch)
    const dir = scratch.path
    for (const file of await readdir(migrationsDir)) {
      if (file.endsWith(".sql")) {
        await copyFile(join(migrationsDir, file), join(dir, file))
      }
    }
    sql = postgres(scratchUrl, { max: 2, onnotice: () => {} })
    await runMigrations(sql, { migrationsDir: dir, logPrefix: "[test]" })
    await seed()
    process.env.DATABASE_URL = scratchUrl
    routes = await loadRoutes()
  }, 120_000)

  afterAll(async () => {
    await sql?.end()
    const admin = postgres(databaseUrl("postgres"), { max: 1 })
    try {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${scratchDatabase}" WITH (FORCE)`)
    } finally {
      await admin.end()
    }
    await Promise.all(stagedDirs.map((dir) => removeScratchDir(dir)))
  }, 60_000)

  beforeEach(() => {
    state.enterprise = false
    routes?.limits.resetSessionExportLimiters()
  })

  const shared: { primary: string; secondary: string } = { primary: "", secondary: "" }

  test("401 on every route without authentication and 401 on internal routes without the service token", async () => {
    as(null)
    const id = randomUUID()
    const p = { params: { id } }
    const results = await Promise.all([
      list("mine"),
      upload(full),
      detail(id),
      content(id),
      call(routes.byId.PATCH, "PATCH", "/x", { ...p, body: "{}", type: "application/json" }),
      call(routes.byId.DELETE, "DELETE", "/x", p),
      call(routes.revoke.POST, "POST", "/x", p),
      call(routes.hold.POST, "POST", "/x", { ...p, body: '{"hold":true}', type: "application/json" }),
      call(routes.candidates.GET, "GET", "/x"),
      call(routes.policy.GET, "GET", "/x"),
      call(routes.policy.PATCH, "PATCH", "/x", { body: "{}", type: "application/json" }),
    ])
    expect(results.map((result) => result.status)).toEqual(Array(results.length).fill(401))
    expect(results.every((result) => result.headers.get("cache-control") === "no-store")).toBe(true)
    const gateway = await Promise.all([
      call(routes.gwRoot.POST, "POST", "/x", { body: "{}", type: "application/json" }),
      call(routes.gwAccessCheck.POST, "POST", "/x", { ...p, body: "{}", type: "application/json" }),
      call(routes.gwById.DELETE, "DELETE", "/x", p),
    ])
    expect(gateway.map((result) => result.status)).toEqual([401, 401, 401])
  })

  test("403 on every cookie mutation without a CSRF token, before anything is written", async () => {
    as(people.owner)
    const id = randomUUID()
    const noCsrf = { csrf: false, params: { id } }
    const results = await Promise.all([
      call(routes.root.POST, "POST", "/x", { ...noCsrf, body: "{}", type: SessionExport.MEDIA_TYPE }),
      call(routes.byId.PATCH, "PATCH", "/x", { ...noCsrf, body: "{}", type: "application/json" }),
      call(routes.byId.DELETE, "DELETE", "/x", noCsrf),
      call(routes.revoke.POST, "POST", "/x", noCsrf),
      call(routes.hold.POST, "POST", "/x", { ...noCsrf, body: "{}", type: "application/json" }),
    ])
    expect(results.map((result) => result.status)).toEqual([403, 403, 403, 403, 403])
    as(people.admin)
    expect(
      (await call(routes.policy.PATCH, "PATCH", "/x", { csrf: false, body: "{}", type: "application/json" })).status,
    ).toBe(403)
    const [count] = await sql`SELECT count(*)::int AS n FROM session_export`
    expect(count).toEqual({ n: 0 })
  })

  test("uploads a sealed export with a grant set and audits it without the title", async () => {
    as(people.owner)
    const result = await upload(
      full,
      share({
        users: [ids.alice, ids.owner],
        roles: [ids.roleEng],
        departments: [{ id: ids.deptRoot, includeSubDepartments: true }],
      }),
    )
    expect(result.status).toBe(201)
    expect(result.headers.get("cache-control")).toBe("no-store")
    shared.primary = result.json.data.id
    const [row] =
      await sql`SELECT title_enc, content_enc, content_sha256, expires_at - created_at AS ttl FROM session_export WHERE id = ${shared.primary}`
    expect(String(row!.title_enc)).toStartWith("ek2:")
    expect(String(row!.content_enc)).not.toContain("Split the middleware")
    expect(String(row!.title_enc)).not.toContain("Refactor")
    expect(row!.content_sha256).toBe(result.json.data.contentSha256)
    const grants =
      await sql`SELECT subject_type FROM session_export_grant WHERE export_id = ${shared.primary} ORDER BY subject_type`
    expect(grants.map((grant) => grant.subject_type)).toEqual(["department", "role", "user"])
    const audits = await sql`SELECT details::text AS details FROM audit_trail WHERE resource_id = ${shared.primary}`
    expect(audits.every((audit) => !String(audit.details).includes("Refactor"))).toBe(true)
    expect(await auditActions(shared.primary)).toContain("session_export.upload")
  })

  test("rejects invalid uploads with the right status and stores nothing", async () => {
    as(people.owner)
    const before = await sql`SELECT count(*)::int AS n FROM session_export`
    const wrongType = await call(routes.root.POST, "POST", "/x", { body: "{}", type: "application/json" })
    expect(wrongType.status).toBe(415)
    expect((await upload({ ...full, signature: "x" })).status).toBe(400)
    expect((await upload({ ...full, session: { ...full.session, title: "a\r\nb" } })).status).toBe(400)
    expect((await upload({ ...full, session: { ...full.session, title: "a\u0000b" } })).status).toBe(400)
    expect((await upload(full, { ...share(), extra: true })).status).toBe(400)
    const deep = JSON.stringify({ bundle: full, share: share(), x: JSON.parse("[".repeat(40) + "]".repeat(40)) })
    expect((await call(routes.root.POST, "POST", "/x", { body: deep, type: SessionExport.MEDIA_TYPE })).status).toBe(
      400,
    )
    expect((await upload(full, share({ users: [ids.foreign] }))).status).toBe(400)
    expect((await upload(full, share({}, { purpose: "archive" }))).status).toBe(403)
    expect((await upload(full, share({}, { ttlDays: 91 }))).status).toBe(400)
    const chunk = new Uint8Array(1024 * 1024).fill(32)
    let sent = 0
    const oversize = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1
        controller.enqueue(chunk)
      },
    })
    const huge = await call(routes.root.POST, "POST", "/x", { body: oversize, type: SessionExport.MEDIA_TYPE })
    expect(huge.status).toBe(413)
    expect(sent).toBeLessThan(15)
    expect(await sql`SELECT count(*)::int AS n FROM session_export`).toEqual(before)
    expect(await auditActions()).toContain("session_export.upload_blocked")
  })

  test("Idempotency-Key replays the same export and refuses a different body", async () => {
    as(people.owner)
    const headers = { "Idempotency-Key": "idem-key-0001" }
    const first = await upload(full, share(), headers)
    const replay = await upload(full, share(), headers)
    expect(first.status).toBe(201)
    expect(replay.status).toBe(200)
    expect(replay.json.data).toMatchObject({ id: first.json.data.id, replayed: true })
    const conflict = await upload({ ...full, tag: "other-tag" }, share(), headers)
    expect(conflict.status).toBe(409)
    shared.secondary = first.json.data.id
  })

  test("re-scans secrets server side: redacts by default and blocks with 422 when policy says block", async () => {
    as(people.owner)
    const withSecret = {
      ...full,
      messages: full.messages.map((message, index) =>
        index === 0
          ? { ...message, parts: [{ type: "text", text: `key ${SECRET}` }, ...message.parts.slice(1)] }
          : message,
      ),
    }
    const redacted = await upload(withSecret)
    expect(redacted.status).toBe(201)
    expect(redacted.json.data.redactionCounts).toEqual({ openai_key: 1 })
    const read = await content(redacted.json.data.id)
    expect(JSON.stringify(read.json.data.bundle)).not.toContain(SECRET)

    as(people.admin)
    const blockPolicy = { ...SessionExport.DEFAULT_POLICY, secretHandling: "block" }
    expect(
      (await call(routes.policy.PATCH, "PATCH", "/x", { body: JSON.stringify(blockPolicy), type: "application/json" }))
        .status,
    ).toBe(200)
    as(people.owner)
    const blocked = await upload(withSecret)
    expect(blocked.status).toBe(422)
    expect(JSON.stringify(blocked.json)).not.toContain(SECRET)
    as(people.admin)
    await call(routes.policy.PATCH, "PATCH", "/x", {
      body: JSON.stringify(SessionExport.DEFAULT_POLICY),
      type: "application/json",
    })
  })

  test("applies the grant matrix at read time across every read path, including a role change", async () => {
    const id = shared.primary
    as(people.alice)
    expect((await detail(id)).status).toBe(200)
    expect((await content(id)).json.data.bundle.session.title).toBe(full.session.title)
    expect((await content(id)).json.data).not.toHaveProperty("untrusted")
    as(people.bob)
    const granted = (await detail(id)).json.data
    expect(granted.permissions.via).toBe("grant")
    expect(granted.permissions).not.toHaveProperty("import")
    expect(granted.audience.access).toBe("view")
    as(people.carol)
    expect((await content(id)).status).toBe(200)
    as({ ...people.carol, roles: [] })
    expect((await content(id)).status).toBe(404)
    expect((await detail(id)).status).toBe(404)
    as(people.mallory)
    const denied = [await detail(id), await content(id)]
    expect(denied.map((result) => result.status)).toEqual([404, 404])
    expect(denied[0]!.json).toEqual(denied[1]!.json)
    as(people.foreign)
    expect((await detail(id)).status).toBe(404)
    expect((await content(id)).status).toBe(404)
    expect((await call(routes.revoke.POST, "POST", "/x", { params: { id } })).status).toBe(404)
    expect((await call(routes.byId.DELETE, "DELETE", "/x", { params: { id } })).status).toBe(404)
    expect(await auditActions(id)).toContain("session_export.denied")
  })

  test("lists Mine, Shared with me and All with the right audience", async () => {
    as(people.owner)
    expect((await list("mine")).json.data.map((row: { id: string }) => row.id)).toContain(shared.primary)
    as(people.alice)
    expect((await list("shared")).json.data.map((row: { id: string }) => row.id)).toEqual([shared.primary])
    expect((await list("all")).status).toBe(403)
    expect((await list("everything")).status).toBe(400)
    as(people.mallory)
    expect((await list("shared")).json.data).toEqual([])
    as(people.admin)
    expect((await list("all")).json.data.length).toBeGreaterThanOrEqual(3)
    as(people.foreign)
    expect((await list("all")).json.data).toEqual([])
  })

  test("shows the owner an access log that includes an admin content read", async () => {
    as(people.admin)
    expect((await content(shared.primary)).json.data.id).toBe(shared.primary)
    as(people.owner)
    const owned = await detail(shared.primary)
    const log = owned.json.data.accessLog as Array<{ action: string; actorEmail: string; via: string | null }>
    expect(log.some((entry) => entry.action === "read_content" && entry.actorEmail === people.admin.email)).toBe(true)
    expect(owned.json.data.grants.length).toBe(3)
    as(people.alice)
    const grantee = await detail(shared.primary)
    expect(grantee.json.data.accessLog).toEqual([])
    expect(grantee.json.data.grants).toEqual([])
  })

  test("PATCH updates the audience and refuses expiry beyond policy or a non-owner", async () => {
    const id = shared.primary
    const patch = (body: unknown) =>
      call(routes.byId.PATCH, "PATCH", "/x", { params: { id }, body: JSON.stringify(body), type: "application/json" })
    as(people.mallory)
    expect((await patch({ tag: "x-tag" })).status).toBe(404)
    as(people.owner)
    const tooLong = new Date(Date.now() + 100 * 86_400_000).toISOString()
    expect((await patch({ expiresAt: tooLong })).status).toBe(400)
    expect((await patch({})).status).toBe(400)
    expect((await patch({ audience: { users: [ids.bob], access: "view" } })).status).toBe(200)
    as(people.alice)
    expect((await content(id)).status).toBe(404)
    as(people.bob)
    expect((await content(id)).status).toBe(200)
    as(people.owner)
    expect((await patch({ audience: { users: [ids.bob], access: "view_import" } })).status).toBe(400)
  })

  test("expiry and revocation close every read path", async () => {
    as(people.owner)
    const expiring = (await upload(full, share({ users: [ids.alice] }))).json.data.id as string
    const revoking = (await upload(full, share({ users: [ids.alice] }))).json.data.id as string
    await sql`UPDATE session_export SET created_at = now() - interval '2 days', expires_at = now() - interval '1 second' WHERE id = ${expiring}`
    expect((await call(routes.revoke.POST, "POST", "/x", { params: { id: revoking } })).status).toBe(200)
    expect((await call(routes.revoke.POST, "POST", "/x", { params: { id: revoking } })).status).toBe(200)
    for (const id of [expiring, revoking]) {
      as(people.alice)
      expect([(await detail(id)).status, (await content(id)).status]).toEqual([404, 404])
      expect((await list("shared")).json.data.map((row: { id: string }) => row.id)).not.toContain(id)
      as(people.owner)
      expect((await detail(id)).status).toBe(200)
      expect((await content(id)).status).toBe(404)
      as(people.admin)
      expect((await content(id)).status).toBe(404)
    }
    as(people.owner)
    expect((await detail(revoking)).json.data.status).toBe("revoked")
    expect((await detail(expiring)).json.data.status).toBe("expired")
  })

  test("detects ciphertext tampering and AAD swaps between exports", async () => {
    as(people.owner)
    const a = (await upload(full)).json.data.id as string
    const b = (await upload({ ...full, tag: "second-copy" })).json.data.id as string
    await sql`UPDATE session_export SET content_enc = (SELECT content_enc FROM session_export WHERE id = ${a}) WHERE id = ${b}`
    expect((await content(b)).status).toBe(500)
    await sql`UPDATE session_export SET content_enc = overlay(content_enc placing 'A' from length(content_enc) - 4 for 1) WHERE id = ${a}`
    const tampered = await content(a)
    expect(tampered.status).toBe(500)
    expect(tampered.json).toEqual({ error: { code: "internal_error", message: "Internal server error", status: 500 } })
  })

  test("legal hold needs Enterprise, blocks deletion and survives the purge until released", async () => {
    as(people.owner)
    const id = (await upload(full)).json.data.id as string
    as(people.admin)
    const hold = (value: boolean) =>
      call(routes.hold.POST, "POST", "/x", {
        params: { id },
        body: JSON.stringify({ hold: value }),
        type: "application/json",
      })
    expect((await hold(true)).status).toBe(403)
    state.enterprise = true
    as(people.owner)
    expect((await hold(true)).status).toBe(404)
    as(people.admin)
    expect((await hold(true)).status).toBe(200)
    as(people.owner)
    expect((await call(routes.byId.DELETE, "DELETE", "/x", { params: { id } })).status).toBe(409)
    await sql`UPDATE session_export SET created_at = now() - interval '40 days', expires_at = now() - interval '8 days' WHERE id = ${id}`
    await routes.purge.purgeExpiredSessionExports()
    expect(await sql`SELECT id FROM session_export WHERE id = ${id}`).toHaveLength(1)
    as(people.admin)
    expect((await content(id)).status).toBe(200)
    expect((await hold(false)).status).toBe(200)
    const purged = await routes.purge.purgeExpiredSessionExports()
    expect(purged).toBeGreaterThanOrEqual(1)
    expect(await sql`SELECT id FROM session_export WHERE id = ${id}`).toHaveLength(0)
    const [purgeAudit] =
      await sql`SELECT details FROM audit_trail WHERE action = 'session_export.purge' AND tenant_id = ${TENANT_A} ORDER BY created_at DESC LIMIT 1`
    expect(Number((purgeAudit!.details as { count: number }).count)).toBeGreaterThanOrEqual(1)
  })

  test("the purge keeps exports inside the seven day grace window", async () => {
    as(people.owner)
    const id = (await upload(full)).json.data.id as string
    await sql`UPDATE session_export SET created_at = now() - interval '10 days', expires_at = now() - interval '6 days' WHERE id = ${id}`
    await routes.purge.purgeExpiredSessionExports()
    expect(await sql`SELECT id FROM session_export WHERE id = ${id}`).toHaveLength(1)
  })

  test("delete is owner or admin only and cascades grants", async () => {
    as(people.mallory)
    expect((await call(routes.byId.DELETE, "DELETE", "/x", { params: { id: shared.secondary } })).status).toBe(404)
    as(people.owner)
    const removed = await call(routes.byId.DELETE, "DELETE", "/x", { params: { id: shared.secondary } })
    expect(removed.status).toBe(204)
    expect(removed.json).toBeNull()
    expect(removed.headers.get("cache-control")).toBe("no-store")
    expect(await sql`SELECT id FROM session_export_grant WHERE export_id = ${shared.secondary}`).toHaveLength(0)
    expect((await detail(shared.secondary)).status).toBe(404)
  })

  test("rate limits reads at 60 a minute and uploads at 10 a minute per user", async () => {
    as(people.bob)
    const statuses: number[] = []
    for (let index = 0; index < 61; index += 1) statuses.push((await content(shared.primary)).status)
    expect(statuses.slice(0, 60).every((status) => status === 200)).toBe(true)
    const limited = await content(shared.primary)
    expect(limited.status).toBe(429)
    const retryAfter = Number(limited.headers.get("retry-after"))
    expect(Number.isInteger(retryAfter)).toBe(true)
    expect(retryAfter).toBeGreaterThanOrEqual(1)
    expect(retryAfter).toBeLessThanOrEqual(60)
    as(people.mallory)
    const uploads: number[] = []
    for (let index = 0; index < 11; index += 1) uploads.push((await upload(full)).status)
    expect(uploads.slice(0, 10).every((status) => status === 201)).toBe(true)
    expect(uploads[10]).toBe(429)
    expect(await auditActions()).toContain("session_export.rate_limited")
  })

  test("the gateway registers, authorizes by audience and deletes WebUI shares", async () => {
    as(null)
    const bearer = { Authorization: `Bearer ${SERVICE_TOKEN}` }
    const post = (handler: Handler, body: unknown, params: object = {}) =>
      call(handler, "POST", "/x", { body: JSON.stringify(body), type: "application/json", headers: bearer, params })
    const registration = {
      ownerSubject: ids.owner,
      ownerEmail: people.owner.email,
      groups: [],
      title: "WebUI conversation",
      audience: { users: [ids.alice] },
    }
    const registerWith = (key: string | null) =>
      call(routes.gwRoot.POST, "POST", "/x", {
        body: JSON.stringify(registration),
        type: "application/json",
        headers: key === null ? bearer : { ...bearer, "Idempotency-Key": key },
      })
    expect((await registerWith(null)).status).toBe(400)
    const key = randomUUID()
    const register = await registerWith(key)
    expect(register.status).toBe(201)
    const replay = await registerWith(key)
    expect(replay.status).toBe(200)
    expect(replay.json.data.exportId).toBe(register.json.data.exportId)
    const exportId = register.json.data.exportId as string
    expect(register.json.data).toMatchObject({ ownerUserId: ids.owner, purpose: "colleague" })
    const viewer = (subject: string, groups: string[] = []) => ({
      subject,
      email: `${subject}@example.test`,
      groups,
    })
    expect((await post(routes.gwAccessCheck.POST, viewer(ids.alice), { id: exportId })).json.data).toMatchObject({
      allowed: true,
      via: "grant",
    })
    expect((await post(routes.gwAccessCheck.POST, viewer("alice"), { id: exportId })).status).toBe(404)
    expect((await post(routes.gwAccessCheck.POST, viewer(ids.alice), { id: exportId })).json.data).toMatchObject({
      allowed: true,
      ownerUserId: ids.owner,
      ownerDisplayName: expect.any(String),
    })
    expect((await post(routes.gwAccessCheck.POST, viewer(ids.mallory), { id: exportId })).status).toBe(404)
    expect(
      (await post(routes.gwAccessCheck.POST, viewer(ids.foreign, ["foreign-admins"]), { id: exportId })).status,
    ).toBe(404)
    const deploymentAdmin = await post(routes.gwAccessCheck.POST, viewer(ids.admin, ["admins"]), { id: exportId })
    expect(deploymentAdmin.status).toBe(200)
    expect(deploymentAdmin.json.data).toMatchObject({ allowed: true, via: "admin", purpose: "colleague" })
    expect(
      (await post(routes.gwAccessCheck.POST, { ...viewer(ids.alice), tenantDirectoryId: "dir-b" }, { id: exportId }))
        .status,
    ).toBe(400)
    expect((await post(routes.gwAccessCheck.POST, { ...viewer(ids.alice), extra: 1 }, { id: exportId })).status).toBe(
      400,
    )
    expect((await post(routes.gwAccessCheck.POST, viewer(ids.alice), { id: shared.primary })).status).toBe(404)
    const remove = (subject: string) =>
      call(routes.gwById.DELETE, "DELETE", "/x", {
        headers: { ...bearer, "x-user-subject": subject, "x-user-groups": "" },
        params: { id: exportId },
      })
    expect((await remove(ids.alice)).status).toBe(404)
    expect((await remove("owner")).status).toBe(404)
    const ownerDeletePolicy = (ownerCanDelete: boolean) =>
      call(routes.policy.PATCH, "PATCH", "/x", {
        body: JSON.stringify({ ...SessionExport.DEFAULT_POLICY, ownerCanDelete }),
        type: "application/json",
      })
    await sql`UPDATE session_export SET legal_hold = true WHERE id = ${exportId}`
    expect((await remove(ids.owner)).status).toBe(409)
    expect((await remove(ids.alice)).status).toBe(404)
    as(people.admin)
    expect((await ownerDeletePolicy(false)).status).toBe(200)
    const heldForOwner = await remove(ids.owner)
    expect(heldForOwner.status).toBe(409)
    expect(heldForOwner.json.error.code).toBe("legal_hold")
    expect((await remove(ids.mallory)).status).toBe(404)
    await sql`UPDATE session_export SET legal_hold = false WHERE id = ${exportId}`
    expect((await remove(ids.owner)).status).toBe(404)
    expect((await ownerDeletePolicy(true)).status).toBe(200)
    expect(await sql`SELECT id FROM session_export WHERE id = ${exportId}`).toHaveLength(1)
    const removed = await remove(ids.owner)
    expect(removed.status).toBe(204)
    expect(removed.json).toBeNull()
    expect((await remove(ids.owner)).status).toBe(404)
    expect(
      (
        await call(routes.gwById.DELETE, "DELETE", "/x", {
          headers: bearer,
          params: { id: exportId },
        })
      ).status,
    ).toBe(400)
    expect(await auditActions(exportId)).toEqual(
      expect.arrayContaining([
        "session_export.gateway_register",
        "session_export.gateway_authorize",
        "session_export.gateway_delete",
        "session_export.denied",
      ]),
    )
  })

  test("the gateway reads and changes only its owner's audience, and audits each change", async () => {
    as(null)
    const bearer = { Authorization: `Bearer ${SERVICE_TOKEN}` }
    const register = await call(routes.gwRoot.POST, "POST", "/x", {
      body: JSON.stringify({
        ownerSubject: ids.owner,
        ownerEmail: people.owner.email,
        groups: [],
        title: "Audience under change",
        audience: { users: [ids.alice] },
      }),
      type: "application/json",
      headers: { ...bearer, "Idempotency-Key": randomUUID() },
    })
    expect(register.status).toBe(201)
    const exportId = register.json.data.exportId as string
    const headersFor = (subject: string | null, token: string | null = SERVICE_TOKEN) => ({
      ...(token === null ? {} : { Authorization: `Bearer ${token}` }),
      ...(subject === null ? {} : { "x-user-subject": subject, "x-user-groups": "" }),
    })
    const read = (subject: string | null, id = exportId, token: string | null = SERVICE_TOKEN) =>
      call(routes.gwAudience.GET, "GET", "/x", { headers: headersFor(subject, token), params: { id } })
    const change = (subject: string | null, body: unknown, id = exportId) =>
      call(routes.gwAudience.PATCH, "PATCH", "/x", {
        body: JSON.stringify(body),
        type: "application/json",
        headers: headersFor(subject),
        params: { id },
      })
    const grantRows = async () =>
      (
        await sql`SELECT subject_type, subject_id, include_sub_departments FROM session_export_grant WHERE export_id = ${exportId} ORDER BY subject_type, subject_id`
      ).map((row) => `${row.subject_type}:${row.subject_id}:${row.include_sub_departments}`)

    const owned = await read(ids.owner)
    expect(owned.status).toBe(200)
    expect(owned.headers.get("cache-control")).toBe("no-store")
    expect(owned.json.data).toMatchObject({ exportId, purpose: "colleague", status: "live", legalHold: false })
    expect(owned.json.data.audience).toEqual([
      { kind: "user", id: ids.alice, name: "alice", email: people.alice.email, includeSubDepartments: false },
    ])

    expect((await read(ids.owner, exportId, null)).status).toBe(401)
    expect((await read(null)).status).toBe(400)
    for (const outsider of [ids.alice, ids.mallory, ids.admin, ids.foreign, "owner"]) {
      expect({ outsider, status: (await read(outsider)).status }).toEqual({ outsider, status: 404 })
    }
    expect((await read(ids.owner, randomUUID())).status).toBe(404)
    expect((await read(ids.owner, "not-an-id")).status).toBe(404)
    expect((await read(ids.owner, shared.primary)).status).toBe(404)

    const before = await grantRows()
    const widened = {
      audience: {
        users: [ids.bob],
        roles: [ids.roleEng],
        departments: [{ id: ids.deptRoot, includeSubDepartments: true }],
      },
    }
    for (const outsider of [ids.alice, ids.admin, ids.foreign]) {
      expect({ outsider, status: (await change(outsider, widened)).status }).toEqual({ outsider, status: 404 })
    }
    expect(await grantRows()).toEqual(before)

    for (const invalid of [
      { audience: { users: [], roles: [], departments: [] } },
      { audience: { users: [ids.owner] } },
      { audience: { users: [randomUUID()] } },
      { audience: { users: ["not-a-uuid"] } },
      { audience: { users: [ids.bob] }, expiresAt: "2030-01-01T00:00:00.000Z" },
      { audience: { users: [ids.bob], everyone: true } },
      {},
    ]) {
      expect({ invalid, status: (await change(ids.owner, invalid)).status }).toEqual({ invalid, status: 400 })
    }
    expect(await grantRows()).toEqual(before)

    const changed = await change(ids.owner, widened)
    expect(changed.status).toBe(200)
    expect(changed.json.data.audience.map((entry: { kind: string; name: string | null }) => entry.kind)).toEqual([
      "user",
      "role",
      "department",
    ])
    expect(changed.json.data.audience[0]).toMatchObject({ id: ids.bob, name: "bob", email: people.bob.email })
    expect(changed.json.data.audience[2]).toMatchObject({ id: ids.deptRoot, name: "Root", includeSubDepartments: true })
    expect(await grantRows()).toHaveLength(3)

    const check = (subject: string) =>
      call(routes.gwAccessCheck.POST, "POST", "/x", {
        body: JSON.stringify({ subject, email: "", groups: [] }),
        type: "application/json",
        headers: bearer,
        params: { id: exportId },
      })
    expect((await check(ids.alice)).status).toBe(404)
    expect((await check(ids.bob)).status).toBe(200)

    await sql`UPDATE session_export SET legal_hold = true WHERE id = ${exportId}`
    const held = await change(ids.owner, { audience: { users: [ids.carol] } })
    expect(held.status).toBe(409)
    expect(held.json.error.code).toBe("legal_hold")
    expect((await read(ids.owner)).json.data.legalHold).toBe(true)
    await sql`UPDATE session_export SET legal_hold = false, revoked_at = now() WHERE id = ${exportId}`
    const ended = await change(ids.owner, { audience: { users: [ids.carol] } })
    expect(ended.status).toBe(409)
    expect(ended.json.error.code).toBe("export_inactive")
    expect((await read(ids.owner)).json.data.status).toBe("revoked")
    expect(await grantRows()).toHaveLength(3)

    const audits =
      await sql`SELECT action, details FROM audit_trail WHERE resource = 'session_export' AND resource_id = ${exportId} AND action = 'session_export.gateway_update'`
    expect(audits).toHaveLength(1)
    expect(audits[0]?.details).toMatchObject({ origin: "gateway", via: "owner", changed: ["audience"], grantCount: 3 })
    expect(await auditActions(exportId)).toEqual(
      expect.arrayContaining(["session_export.gateway_view", "session_export.gateway_update", "session_export.denied"]),
    )
  })

  test("policy: members read, only admins write, archive needs Enterprise", async () => {
    as(people.mallory)
    const read = await call(routes.policy.GET, "GET", "/x")
    expect(read.json.data.policy.allowedPurposes).toEqual(["colleague", "support"])
    expect(read.json.data.viewer.isAdmin).toBe(false)
    const body = JSON.stringify({
      ...SessionExport.DEFAULT_POLICY,
      allowedPurposes: ["colleague", "archive"],
      maxTtlDays: 3650,
    })
    expect((await call(routes.policy.PATCH, "PATCH", "/x", { body, type: "application/json" })).status).toBe(403)
    as(people.admin)
    expect((await call(routes.policy.PATCH, "PATCH", "/x", { body, type: "application/json" })).status).toBe(403)
    expect(
      (
        await call(routes.policy.PATCH, "PATCH", "/x", {
          body: JSON.stringify({ ...SessionExport.DEFAULT_POLICY, supportRoleIds: [randomUUID()] }),
          type: "application/json",
        })
      ).status,
    ).toBe(400)
    state.enterprise = true
    expect((await call(routes.policy.PATCH, "PATCH", "/x", { body, type: "application/json" })).status).toBe(200)
    as(people.owner)
    const archived = await upload(full, share({}, { purpose: "archive", ttlDays: 3000 }))
    expect(archived.status).toBe(201)
    expect((await upload(full, share({}, { ttlDays: 91 }))).status).toBe(400)
  })

  test("policy: chat downloads default to allowed, survive an older body and stay out of the engine block", async () => {
    as(people.admin)
    const current = (await call(routes.policy.GET, "GET", "/x")).json.data.policy as SessionExport.Policy
    expect(current.ownerCanDownload).toBe(true)
    const patchPolicy = (policy: object) =>
      call(routes.policy.PATCH, "PATCH", "/x", { body: JSON.stringify(policy), type: "application/json" })
    expect((await patchPolicy({ ...current, ownerCanDownload: false })).status).toBe(200)
    const [stored] = await sql`SELECT owner_can_download FROM session_export_policy WHERE tenant_id = ${TENANT_A}`
    expect(stored?.owner_can_download).toBe(false)
    const { ownerCanDownload: _omitted, ...older } = current
    const kept = await patchPolicy(older)
    expect(kept.status).toBe(200)
    expect(kept.json.data.policy.ownerCanDownload).toBe(false)
    as(people.mallory)
    expect((await call(routes.policy.GET, "GET", "/x")).json.data.policy.ownerCanDownload).toBe(false)
    const { loadAgentSessionExportsBlock } = await import("./policy")
    const { getEffectiveLicenseContext } = await import("#lib/server/license-features.ts")
    const block = await loadAgentSessionExportsBlock(TENANT_A, await getEffectiveLicenseContext(TENANT_A))
    expect("ownerCanDownload" in block).toBe(false)
    expect(ManagedConfigSections.SessionExports.safeParse(block).success).toBe(true)
    as(people.admin)
    expect((await patchPolicy(current)).status).toBe(200)
    const [restored] = await sql`SELECT owner_can_download FROM session_export_policy WHERE tenant_id = ${TENANT_A}`
    expect(restored?.owner_can_download).toBe(true)
  })

  test("Enterprise ingest applies PII DLP on top of secret scanning", async () => {
    state.enterprise = true
    as(people.owner)
    const withPii = {
      ...full,
      messages: full.messages.map((message, index) =>
        index === 0
          ? { ...message, parts: [{ type: "text", text: "ssn 123-45-6789" }, ...message.parts.slice(1)] }
          : message,
      ),
    }
    const result = await upload(withPii)
    expect(result.status).toBe(201)
    expect(result.json.data.redactionCounts).toEqual({ pii: 1 })
    state.enterprise = false
    const community = await upload(withPii)
    expect(community.json.data.redactionCounts).toEqual({})
  })

  test("every reply the engine relays matches the engine API schema", async () => {
    as(people.owner)
    const created = await upload(full, share({ users: [ids.alice] }))
    expect(created.status).toBe(201)
    expect(SessionExportApi.Receipt.safeParse(created.json.data).success).toBe(true)
    const listed = await list("mine")
    expect(SessionExportApi.Summary.array().safeParse(listed.json.data).success).toBe(true)
    const candidates = await call(routes.candidates.GET, "GET", "/api/v1/session-export-audience?query=a")
    expect(SessionExportApi.AudienceCandidates.safeParse(candidates.json.data).success).toBe(true)
    const id = created.json.data.id as string
    const revoked = await call(routes.revoke.POST, "POST", "/x", { params: { id } })
    expect(SessionExportApi.Revocation.safeParse(revoked.json.data).success).toBe(true)
  })

  test("audit rows never contain titles or message text", async () => {
    const rows = await sql`SELECT details::text AS details FROM audit_trail WHERE resource = 'session_export'`
    expect(rows.length).toBeGreaterThan(20)
    for (const row of rows) {
      const details = String(row.details)
      expect(details).not.toContain(full.session.title)
      expect(details).not.toContain("Split the middleware")
      expect(details).not.toContain(SECRET)
    }
  })
})
