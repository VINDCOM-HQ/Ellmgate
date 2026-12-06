import { beforeEach, describe, expect, mock, test } from "bun:test"
import { getTableName } from "drizzle-orm"

const TENANT = "11110000-0000-4000-8000-000000000001"
const SERVER_ID = "11110000-0000-4000-8000-0000000000b1"
const ACTOR_USER_ID = "11110000-0000-4000-8000-0000000000c1"
const CSRF_TOKEN = "csrf-token-abc"

const SECRET = "sk-live-tenant-shared-DO-NOT-LEAK-8f3a1c"
const REPLACEMENT_SECRET = "sk-live-rotated-ALSO-DO-NOT-LEAK-2b7e94"

type Row = Record<string, unknown>

const fixtures = new Map<string, Row[]>()
const inserts: Row[] = []
const updates: Row[] = []
const auditCalls: Array<{ status: number; details?: Record<string, unknown> }> = []

function setRows(table: string, rows: Row[]): void {
  fixtures.set(table, rows)
}

function makeDb() {
  return {
    select(projection?: Record<string, unknown>) {
      let tableName = ""
      const builder: Record<string, unknown> = {
        from(table: unknown) {
          tableName = getTableName(table as never)
          return builder
        },
        where: () => builder,
        limit: () => builder,
        orderBy: () => builder,
        then(resolve: (rows: Row[]) => unknown) {
          const rows = (fixtures.get(tableName) ?? []).map((row) => {
            if (!projection) return { ...row }
            const picked: Row = {}
            for (const key of Object.keys(projection)) picked[key] = row[key]
            return picked
          })
          return Promise.resolve(resolve(rows))
        },
      }
      return builder
    },
    insert(table: unknown) {
      const tableName = getTableName(table as never)
      return {
        values(values: Row) {
          inserts.push(values)
          const builder = {
            returning: async () => [{ id: SERVER_ID, tenantId: TENANT, ...values }],
            onConflictDoNothing: () => builder,
            then(resolve: (value: unknown) => unknown) {
              return Promise.resolve(resolve(undefined))
            },
          }
          return builder
        },
      }
    },
    update(table: unknown) {
      const tableName = getTableName(table as never)
      return {
        set(values: Row) {
          updates.push(values)
          return {
            where: () => ({
              returning: async () => (fixtures.get(tableName) ?? []).map((row) => ({ ...row, ...values })),
            }),
          }
        },
      }
    },
  }
}

interface AuthDouble {
  tenantId: string
  userId: string
  email: string
  roles: string[]
  session: { csrfToken: string } | null
}

let authResult: AuthDouble

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async () => authResult,
  requireAuth: async () => authResult,
  validateCsrf: () => undefined,
}))

mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (
    _auth: unknown,
    _request: Request,
    status: number,
    options?: { details?: Record<string, unknown> },
  ) => {
    auditCalls.push({ status, details: options?.details })
  },
}))

mock.module("#lib/server/config-publisher.ts", () => ({
  ConfigPublisher: { publishConfigChanged: () => undefined },
}))

mock.module("#lib/server/secret-fields.ts", () => ({
  encryptTenantField: async (value: unknown) => `enc:${JSON.stringify(value)}`,
  readTenantField: async (enc: string | null, _tenantId: string, fallback: unknown) => {
    if (typeof enc === "string" && enc.startsWith("enc:")) return JSON.parse(enc.slice(4))
    return fallback
  },
}))

mock.module("#lib/server/mcp-discovery-store.ts", () => ({
  resolveObserverUserId: async () => ACTOR_USER_ID,
}))

mock.module("#db", () => ({ db: () => makeDb() }))

const { GET: LIST, POST } = await import("./+server")
const { GET: DETAIL, PATCH } = await import("./[id]/+server")

function makeRequest(method: string, body?: unknown): Request {
  return new Request(`https://console.example/api/v1/mcp-servers/${SERVER_ID}`, {
    method,
    headers: { "Content-Type": "application/json", "x-csrf-token": CSRF_TOKEN },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

async function post(body: unknown): Promise<Response> {
  return POST({ request: makeRequest("POST", body) } as never)
}

async function put(body: unknown): Promise<Response> {
  return PATCH({ request: makeRequest("PATCH", body), params: { id: SERVER_ID } } as never)
}

async function detail(): Promise<Response> {
  return DETAIL({ request: makeRequest("GET"), params: { id: SERVER_ID } } as never)
}

async function list(): Promise<Response> {
  return LIST({ request: makeRequest("GET") } as never)
}

function storedRow(overrides: Row = {}): Row {
  return {
    id: SERVER_ID,
    tenantId: TENANT,
    name: "acme",
    slug: "acme",
    type: "remote",
    url: "https://mcp.acme.example/",
    enabled: true,
    command: [],
    args: [],
    env: {},
    secretsEnc: null,
    headersEnc: null,
    credentialMode: "tenant_shared",
    tenantCredentialEnc: `enc:${JSON.stringify({ value: SECRET })}`,
    tenantCredentialHeader: "Authorization",
    tenantCredentialScheme: "Bearer",
    tenantCredentialUpdatedAt: new Date("2026-01-02T03:04:05.000Z"),
    tenantCredentialUpdatedBy: ACTOR_USER_ID,
    ...overrides,
  }
}

function createBody(overrides: Row = {}): Row {
  return {
    name: "acme",
    url: "https://mcp.acme.example/",
    credentialMode: "tenant_shared",
    tenantCredential: { value: SECRET },
    ...overrides,
  }
}

beforeEach(() => {
  fixtures.clear()
  inserts.length = 0
  updates.length = 0
  auditCalls.length = 0
  authResult = {
    tenantId: TENANT,
    userId: "idp:admin",
    email: "admin@ellmgate.invalid",
    roles: ["admins"],
    session: { csrfToken: CSRF_TOKEN },
  }
  setRows("mcp_server", [])
  setRows("mcp_oauth_client", [])
})

describe("the shared MCP credential never crosses the wire", () => {
  test("the create response body contains neither the secret nor its ciphertext", async () => {
    const response = await post(createBody())
    expect(response.status).toBe(201)

    const raw = await response.text()
    expect(raw).not.toContain(SECRET)
    expect(raw).not.toContain("tenantCredentialEnc")
    expect(raw).not.toContain("enc:")

    expect(inserts[0]?.tenantCredentialEnc).toBe(`enc:${JSON.stringify({ value: SECRET })}`)
    expect(JSON.parse(raw).data.hasTenantCredential).toBe(true)
  })

  test("the update response body contains neither the old nor the new secret", async () => {
    setRows("mcp_server", [storedRow()])

    const response = await put({ tenantCredential: { value: REPLACEMENT_SECRET } })
    expect(response.status).toBe(200)

    const raw = await response.text()
    expect(raw).not.toContain(SECRET)
    expect(raw).not.toContain(REPLACEMENT_SECRET)
    expect(raw).not.toContain("tenantCredentialEnc")
  })

  test("the detail and list read paths never return the stored secret", async () => {
    setRows("mcp_server", [storedRow()])

    const detailRaw = await (await detail()).text()
    expect(detailRaw).not.toContain(SECRET)
    expect(detailRaw).not.toContain("tenantCredentialEnc")
    expect(JSON.parse(detailRaw).data.hasTenantCredential).toBe(true)
    expect(JSON.parse(detailRaw).data.tenantCredentialHeader).toBe("Authorization")

    const listRaw = await (await list()).text()
    expect(listRaw).not.toContain(SECRET)
    expect(listRaw).not.toContain("tenantCredentialEnc")
  })

  test("a rejected write echoes no part of the credential in the error body", async () => {
    const tooLong = "z".repeat(9000)
    const rejected = await post(createBody({ tenantCredential: { value: tooLong } }))
    expect(rejected.status).toBe(400)
    const rawRejected = await rejected.text()
    expect(rawRejected).not.toContain(tooLong)
    expect(rawRejected).not.toContain(tooLong.slice(0, 64))

    const modeMismatch = await post(createBody({ credentialMode: "none" }))
    expect(modeMismatch.status).toBe(400)
    const rawMismatch = await modeMismatch.text()
    expect(rawMismatch).not.toContain(SECRET)

    const controlCharacters = await post(createBody({ tenantCredential: { value: `sk-live-${SECRET}\r\nX-Evil: 1` } }))
    expect(controlCharacters.status).toBe(400)
    expect(await controlCharacters.text()).not.toContain(SECRET)
  })

  test("no audit record carries the credential value", async () => {
    setRows("mcp_server", [storedRow()])
    await post(createBody())
    await put({ tenantCredential: { value: REPLACEMENT_SECRET } })
    await put({ tenantCredential: null })

    expect(auditCalls.length).toBeGreaterThan(0)
    const serialised = JSON.stringify(auditCalls)
    expect(serialised).not.toContain(SECRET)
    expect(serialised).not.toContain(REPLACEMENT_SECRET)
    expect(serialised).toContain("tenantCredentialAction")
  })
})

describe("set, replace, clear and leave-alone semantics", () => {
  test("omitting the field leaves the stored credential untouched", async () => {
    setRows("mcp_server", [storedRow()])
    const response = await put({ description: "renamed" })
    expect(response.status).toBe(200)

    expect(Object.keys(updates[0] ?? {})).not.toContain("tenantCredentialEnc")
    expect(JSON.parse(await response.text()).data.hasTenantCredential).toBe(true)
  })

  test("an explicit null clears the ciphertext and records who did it", async () => {
    setRows("mcp_server", [storedRow()])
    const response = await put({ tenantCredential: null })
    expect(response.status).toBe(200)

    expect(updates[0]?.tenantCredentialEnc).toBeNull()
    expect(updates[0]?.tenantCredentialUpdatedBy).toBe(ACTOR_USER_ID)
    expect(JSON.parse(await response.text()).data.hasTenantCredential).toBe(false)
  })

  test("replacing writes new ciphertext without ever reading the old value back to the client", async () => {
    setRows("mcp_server", [storedRow()])
    const response = await put({ tenantCredential: { value: REPLACEMENT_SECRET, scheme: "Token" } })
    expect(response.status).toBe(200)

    expect(updates[0]?.tenantCredentialEnc).toBe(`enc:${JSON.stringify({ value: REPLACEMENT_SECRET })}`)
    expect(updates[0]?.tenantCredentialScheme).toBe("Token")
    const body = JSON.parse(await response.text())
    expect(body.data.tenantCredentialScheme).toBe("Token")
    expect(body.data.hasTenantCredential).toBe(true)
  })

  test("moving off tenant_shared drops the credential rather than orphaning it", async () => {
    setRows("mcp_server", [storedRow()])
    const response = await put({ credentialMode: "none" })
    expect(response.status).toBe(200)

    expect(updates[0]?.tenantCredentialEnc).toBeNull()
    const details = auditCalls.at(-1)?.details ?? {}
    expect(details.tenantCredentialAction).toBe("cleared_on_mode_change")
  })

  test("a credential cannot be attached to a server that is not tenant_shared", async () => {
    setRows("mcp_server", [storedRow({ credentialMode: "none", tenantCredentialEnc: null })])
    const response = await put({ credentialMode: "none", tenantCredential: { value: SECRET } })
    expect(response.status).toBe(400)
    expect(await response.text()).not.toContain(SECRET)
    expect(updates).toEqual([])
  })

  test("omitting the mode does not smuggle a credential onto a non-tenant_shared server", async () => {
    setRows("mcp_server", [storedRow({ credentialMode: "none", tenantCredentialEnc: null })])
    const response = await put({ tenantCredential: { value: SECRET } })
    expect(response.status).toBe(422)
    const body = await response.text()
    expect(body).not.toContain(SECRET)
    expect(JSON.parse(body).error.code).toBe("mcp_tenant_credential_mode_mismatch")
    expect(updates).toEqual([])
  })
})
