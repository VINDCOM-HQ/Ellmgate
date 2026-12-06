import { beforeEach, describe, expect, mock, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { Column, Param, StringChunk, getTableColumns, getTableName, is } from "drizzle-orm"
import { mockAuditSigningKey } from "#lib/server/audit-signing.test-support.ts"

mockAuditSigningKey()

const SERVICE_TOKEN = "gateway-service-token-0123456789abcdef"
const TENANT = "11110000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "22220000-0000-4000-8000-000000000002"

const SERVER_JIRA = "11110000-0000-4000-8000-0000000000b1"
const SERVER_SHARED = "11110000-0000-4000-8000-0000000000b2"
const SERVER_NOTION = "11110000-0000-4000-8000-0000000000b3"
const FOREIGN_SERVER = "22220000-0000-4000-8000-0000000000b9"

const CLIENT_JIRA = "11110000-0000-4000-8000-0000000000c1"
const CLIENT_NOTION = "11110000-0000-4000-8000-0000000000c2"
const FOREIGN_CLIENT = "22220000-0000-4000-8000-0000000000c9"

const SECRET_CIPHERTEXT = "ek1:do-not-leak-ciphertext"
const CLIENT_SECRET = "cs-live-do-not-leak-0123456789"
const FOREIGN_SECRET_CIPHERTEXT = "ek1:foreign-ciphertext"
const FOREIGN_CLIENT_SECRET = "cs-foreign-do-not-leak"

type Row = Record<string, unknown>

const fixtures = new Map<string, Row[]>()
const inserted = new Map<string, Row[]>()
const tenantResolveCalls: string[] = []
const logLines: string[] = []
let tenantOutcome: string | Error = TENANT
let serviceToken: string | undefined = SERVICE_TOKEN
let insertFails = false

function setRows(table: string, rows: Row[]): void {
  fixtures.set(table, rows)
}

function flattenChunks(node: unknown, out: unknown[]): void {
  const candidate = node as { queryChunks?: unknown[] } | null
  if (candidate && typeof candidate === "object" && Array.isArray(candidate.queryChunks)) {
    for (const chunk of candidate.queryChunks) flattenChunks(chunk, out)
    return
  }
  out.push(node)
}

interface Equality {
  readonly column: unknown
  readonly value: unknown
}

function equalityConstraints(condition: unknown): Equality[] {
  if (condition === undefined || condition === null) return []
  const flat: unknown[] = []
  flattenChunks(condition, flat)
  const found: Equality[] = []
  for (let index = 0; index + 2 < flat.length; index += 1) {
    const column = flat[index]
    const operator = flat[index + 1]
    const param = flat[index + 2]
    if (!is(column, Column)) continue
    if (!is(operator, StringChunk)) continue
    if ((operator as unknown as { value: string[] }).value.join("") !== " = ") continue
    if (!is(param, Param)) continue
    found.push({ column, value: (param as unknown as { value: unknown }).value })
  }
  return found
}

function rowMatches(row: Row, table: unknown, constraints: readonly Equality[]): boolean {
  const columns = Object.entries(getTableColumns(table as never)) as Array<[string, unknown]>
  for (const constraint of constraints) {
    const entry = columns.find(([, column]) => column === constraint.column)
    if (!entry) continue
    if (row[entry[0]] !== constraint.value) return false
  }
  return true
}

function makeDb() {
  return {
    select(projection?: Record<string, unknown>) {
      let table: unknown
      let tableName = ""
      let constraints: readonly Equality[] = []
      let cap = Number.POSITIVE_INFINITY
      const builder: Record<string, unknown> = {
        from(source: unknown) {
          table = source
          tableName = getTableName(source as never)
          return builder
        },
        where(condition: unknown) {
          constraints = equalityConstraints(condition)
          return builder
        },
        limit(value: number) {
          cap = value
          return builder
        },
        orderBy: () => builder,
        then(resolve: (rows: Row[]) => unknown) {
          const rows = (fixtures.get(tableName) ?? [])
            .filter((row) => rowMatches(row, table, constraints))
            .slice(0, cap)
            .map((row) => {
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
        values(row: Row) {
          return {
            then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
              if (insertFails) {
                const failure = new Error("audit write refused")
                return reject ? Promise.resolve(reject(failure)) : Promise.reject(failure)
              }
              inserted.set(tableName, [...(inserted.get(tableName) ?? []), row])
              return Promise.resolve(resolve(undefined))
            },
          }
        },
      }
    },
  }
}

mock.module("#db", () => ({ db: () => makeDb() }))

const CONSOLE_GATEWAY_URL = "https://gw.example.com"
let consoleGatewayUrl = CONSOLE_GATEWAY_URL

mock.module("#runtime-env", () => ({
  env: () => ({ GATEWAY_TO_CONSOLE_TOKEN: serviceToken, GATEWAY_URL: consoleGatewayUrl }),
}))

mock.module("#lib/server/gateway-tenant.ts", () => ({
  gatewayDeploymentTenantId: async () => {
    tenantResolveCalls.push("deployment")
    if (tenantOutcome instanceof Error) throw tenantOutcome
    return tenantOutcome
  },
}))

mock.module("#lib/server/secret-fields.ts", () => ({
  readTenantField: async <T>(encrypted: string | null, tenantId: string, fallback: T) => {
    if (encrypted === SECRET_CIPHERTEXT && tenantId === TENANT) {
      return { clientSecret: CLIENT_SECRET } as unknown as T
    }
    if (encrypted === FOREIGN_SECRET_CIPHERTEXT && tenantId === FOREIGN_TENANT) {
      return { clientSecret: FOREIGN_CLIENT_SECRET } as unknown as T
    }
    return fallback
  },
  encryptTenantField: async () => SECRET_CIPHERTEXT,
}))

function captureLogs(): void {
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    const original = console[level].bind(console)
    console[level] = (...args: unknown[]) => {
      logLines.push(args.map((value) => (typeof value === "string" ? value : JSON.stringify(value))).join(" "))
      original(...(args as []))
    }
  }
}
captureLogs()

const { GET } = await import("./+server")

interface CallOptions {
  readonly token?: string | null
  readonly serverName?: string
  readonly query?: string
  readonly extraHeaders?: Record<string, string>
}

async function call(options: CallOptions = {}) {
  const headers: Record<string, string> = { ...(options.extraHeaders ?? {}) }
  const token = options.token === undefined ? SERVICE_TOKEN : options.token
  if (token !== null) headers.authorization = `Bearer ${token}`

  const serverName = options.serverName ?? "jira"
  const search = new URLSearchParams({ serverName })
  const url = new URL(
    `https://console.example.internal/internal/v1/gateway/mcp-oauth-clients?${search.toString()}${options.query ?? ""}`,
  )
  const request = new Request(url, { method: "GET", headers })
  const response = await GET({ request, url, params: {} } as never)
  const text = await response.clone().text()
  return { response, text, payload: text.trim() === "" ? undefined : JSON.parse(text) }
}

function server(id: string, name: string, overrides: Row = {}): Row {
  return {
    id,
    tenantId: TENANT,
    name,
    slug: name,
    type: "remote",
    url: `https://${name}.example.invalid/mcp`,
    enabled: true,
    credentialMode: "per_user_oauth",
    oauthClientId: null,
    ...overrides,
  }
}

function oauthClient(id: string, overrides: Row = {}): Row {
  return {
    id,
    tenantId: TENANT,
    label: "Jira",
    issuer: "https://mcp.atlassian.example/v1",
    registrationMode: "pre_registered",
    clientId: "pasted-client-id",
    clientSecretEnc: SECRET_CIPHERTEXT,
    clientSecretUpdatedAt: new Date("2026-01-01T00:00:00Z"),
    tokenEndpointAuthMethod: "client_secret_post",
    cimdDocumentUrl: null,
    redirectUri: "https://gw.example.com/mcp/oauth/callback",
    defaultScopes: ["read:jira-work"],
    supportsRefreshToken: true,
    supportsIdJag: false,
    enabled: true,
    ...overrides,
  }
}

beforeEach(() => {
  fixtures.clear()
  inserted.clear()
  tenantResolveCalls.length = 0
  logLines.length = 0
  tenantOutcome = TENANT
  serviceToken = SERVICE_TOKEN
  insertFails = false

  setRows("mcp_server", [
    server(SERVER_JIRA, "jira", { oauthClientId: CLIENT_JIRA }),
    server(SERVER_SHARED, "github", { credentialMode: "tenant_shared", oauthClientId: CLIENT_JIRA }),
    server(SERVER_NOTION, "notion", { oauthClientId: CLIENT_NOTION }),
    server(FOREIGN_SERVER, "secretcorp", {
      tenantId: FOREIGN_TENANT,
      oauthClientId: FOREIGN_CLIENT,
    }),
  ])
  setRows("mcp_oauth_client", [
    oauthClient(CLIENT_JIRA),
    oauthClient(CLIENT_NOTION, {
      label: "Notion",
      registrationMode: "cimd",
      clientId: "https://gw.example.com/.well-known/mcp-client",
      clientSecretEnc: null,
      tokenEndpointAuthMethod: "none",
      cimdDocumentUrl: "https://gw.example.com/.well-known/mcp-client",
      defaultScopes: [],
    }),
    oauthClient(FOREIGN_CLIENT, {
      tenantId: FOREIGN_TENANT,
      label: "Secretcorp",
      clientId: "foreign-client-id",
      clientSecretEnc: FOREIGN_SECRET_CIPHERTEXT,
    }),
  ])
})

interface WireClient {
  id: string
  label: string
  issuer: string
  registrationMode: string
  clientId: string
  clientSecret?: string
  tokenEndpointAuthMethod: string
  cimdDocumentUrl?: string | null
  redirectUri: string
  defaultScopes: string[]
  supportsRefreshToken: boolean
  enabled: boolean
  serverUrl: string
  mcpServerId?: string | null
  gatewayUrl: string
}

interface WirePayload {
  data: WireClient[]
}

async function only(options: CallOptions = {}) {
  const result = (await call(options)) as { response: Response; text: string; payload: WirePayload }
  expect(result.response.status).toBe(200)
  expect(result.payload.data).toHaveLength(1)
  const [client] = result.payload.data
  if (!client) throw new Error("no client")
  return { ...result, client }
}

async function none(options: CallOptions = {}) {
  const result = (await call(options)) as { response: Response; text: string; payload: WirePayload }
  expect(result.response.status).toBe(200)
  expect(result.payload.data).toEqual([])
  return result
}

describe("GET .../mcp-oauth-clients?serverName= — the broker's client config", () => {
  test("a configured per-user OAuth client comes back joined to the server it serves", async () => {
    const { client } = await only()
    const payload = { data: client }

    expect(payload.data.id).toBe(CLIENT_JIRA)
    expect(payload.data.label).toBe("Jira")
    expect(payload.data.issuer).toBe("https://mcp.atlassian.example/v1")
    expect(payload.data.registrationMode).toBe("pre_registered")
    expect(payload.data.clientId).toBe("pasted-client-id")
    expect(payload.data.tokenEndpointAuthMethod).toBe("client_secret_post")
    expect(payload.data.redirectUri).toBe("https://gw.example.com/mcp/oauth/callback")
    expect(payload.data.defaultScopes).toEqual(["read:jira-work"])
    expect(payload.data.supportsRefreshToken).toBe(true)
    expect(payload.data.enabled).toBe(true)
    expect(payload.data.serverUrl).toBe("https://jira.example.invalid/mcp")
    expect(payload.data.mcpServerId).toBe(SERVER_JIRA)
  })

  test("an empty list when the named server has no per-user OAuth client, so every begin fails closed", async () => {
    setRows("mcp_server", [server(SERVER_JIRA, "jira", { oauthClientId: null })])
    await none()
  })

  test("an empty list for a server name that does not exist at all", async () => {
    await none({ serverName: "nowhere" })
  })

  test("an empty list when the linked OAuth client row has been deleted underneath the server", async () => {
    setRows("mcp_oauth_client", [])
    await none()
  })

  test("an empty list for a server that is not in per_user_oauth mode, so no secret is minted for a shared server", async () => {
    const { text } = await none({ serverName: "github" })
    expect(text).not.toContain(CLIENT_SECRET)
  })

  test("an empty list for a disabled server", async () => {
    setRows("mcp_server", [server(SERVER_JIRA, "jira", { oauthClientId: CLIENT_JIRA, enabled: false })])
    await none()
  })

  test("a disabled OAuth client is reported as disabled rather than silently enabled", async () => {
    setRows("mcp_oauth_client", [oauthClient(CLIENT_JIRA, { enabled: false })])
    const { client } = await only()
    expect(client.enabled).toBe(false)
  })

  test("the response is never cached", async () => {
    const { response } = await call()
    expect(response.headers.get("cache-control")).toBe("no-store")
  })

  test("the envelope is { data: [...] }, a filtered collection of at most one client", async () => {
    const { payload } = (await call()) as { payload: WirePayload }
    expect(Object.keys(payload)).toEqual(["data"])
    expect(Array.isArray(payload.data)).toBe(true)
  })

  test("the client carries the console's GATEWAY_URL as the broker's origin", async () => {
    const { client } = await only()
    expect(client.gatewayUrl).toBe(CONSOLE_GATEWAY_URL)
  })

  test("an internal http GATEWAY_URL is sent as the broker's origin", async () => {
    consoleGatewayUrl = "http://gateway.corp.internal:8787"
    try {
      const { client } = await only()
      expect(client.gatewayUrl).toBe("http://gateway.corp.internal:8787")
    } finally {
      consoleGatewayUrl = CONSOLE_GATEWAY_URL
    }
  })

  test("a GATEWAY_URL that is not an origin is never sent to the broker", async () => {
    consoleGatewayUrl = "https://gw.example.com/elsewhere"
    try {
      const { response, text } = (await call()) as { response: Response; text: string }
      expect(response.status).toBe(500)
      expect(text).not.toContain("elsewhere")
    } finally {
      consoleGatewayUrl = CONSOLE_GATEWAY_URL
    }
  })
})

describe("GET .../mcp-oauth-clients?serverName= — the client secret", () => {
  test("a confidential client's secret reaches the gateway, which is the OAuth client", async () => {
    const { client } = await only()
    expect(client.clientSecret).toBe(CLIENT_SECRET)
  })

  test("a public client gets no secret field at all", async () => {
    const { text, client } = await only({ serverName: "notion" })
    expect(client.tokenEndpointAuthMethod).toBe("none")
    expect(client.clientSecret).toBeUndefined()
    expect(text).not.toContain("clientSecret")
  })

  test("a CIMD client gets no secret even if one is stored against the row", async () => {
    setRows("mcp_oauth_client", [
      oauthClient(CLIENT_NOTION, {
        label: "Notion",
        registrationMode: "cimd",
        clientId: "https://gw.example.com/.well-known/mcp-client",
        clientSecretEnc: SECRET_CIPHERTEXT,
        tokenEndpointAuthMethod: "client_secret_post",
        cimdDocumentUrl: "https://gw.example.com/.well-known/mcp-client",
      }),
    ])
    const { text } = await call({ serverName: "notion" })
    expect(text).not.toContain(CLIENT_SECRET)
    expect(text).not.toContain("clientSecret")
  })

  test("the ciphertext never travels either, in any response", async () => {
    for (const name of ["jira", "notion", "github", "nowhere"]) {
      const { text } = await call({ serverName: name })
      expect(text).not.toContain(SECRET_CIPHERTEXT)
      expect(text).not.toContain("clientSecretEnc")
      expect(text).not.toContain("clientSecretUpdatedAt")
    }
  })

  test("the client secret appears only in the clientSecret field", async () => {
    const { client, text } = await only()
    const withoutSecret = { ...client }
    delete withoutSecret.clientSecret
    expect(JSON.stringify(withoutSecret)).not.toContain(CLIENT_SECRET)
    expect(text.split(CLIENT_SECRET).length - 1).toBe(1)
  })

  test("no log line carries the secret or its ciphertext", async () => {
    await call()
    const logged = logLines.join("\n")
    expect(logged).not.toContain(CLIENT_SECRET)
    expect(logged).not.toContain(SECRET_CIPHERTEXT)
  })

  test("a confidential client whose stored secret cannot be produced fails closed, with no partial config", async () => {
    setRows("mcp_oauth_client", [oauthClient(CLIENT_JIRA, { clientSecretEnc: null })])
    const { response, text } = await call()
    expect(response.status).toBe(422)
    expect(text).not.toContain("pasted-client-id")
  })

  test("handing out the secret is audited, and an unauditable read hands out nothing", async () => {
    await call()
    const rows = inserted.get("audit_trail") ?? []
    expect(rows).toHaveLength(1)
    expect(rows[0]?.action).toBe("gateway.mcp_oauth_client.secret.access")
    expect(rows[0]?.actorId).toBe("00000000-0000-0000-0000-000000000000")
    expect(rows[0]?.details).toMatchObject({ subject: "gateway-service" })
    expect(JSON.stringify(rows[0])).not.toContain(CLIENT_SECRET)

    inserted.clear()
    insertFails = true
    const { response, text } = await call()
    expect(response.status).toBeGreaterThanOrEqual(500)
    expect(text).not.toContain(CLIENT_SECRET)
  })

  test("a public client is not audited, because nothing sensitive left the console", async () => {
    await call({ serverName: "notion" })
    expect(inserted.get("audit_trail") ?? []).toHaveLength(0)
  })
})

describe("GET .../mcp-oauth-clients?serverName= — tenancy", () => {
  test("the tenant is the deployment tenant, derived on the server", async () => {
    await call()
    expect(tenantResolveCalls).toEqual(["deployment"])
  })

  test("a client-supplied tenant in a header is ignored and one in the query string is refused", async () => {
    const { client } = await only({ extraHeaders: { "x-tenant-id": FOREIGN_TENANT } })
    expect(tenantResolveCalls).toEqual(["deployment"])
    expect(client.id).toBe(CLIENT_JIRA)
    expect((await call({ query: `&tenantId=${FOREIGN_TENANT}` })).response.status).toBe(400)
  })

  test("a foreign-tenant server is not reachable from this deployment", async () => {
    const { text } = await none({ serverName: "secretcorp" })
    expect(text).not.toContain(FOREIGN_CLIENT)
    expect(text).not.toContain(FOREIGN_CLIENT_SECRET)
  })

  test("a deployment bound to another tenant resolves that tenant's own client, never this one's", async () => {
    tenantOutcome = FOREIGN_TENANT
    const { text, client } = await only({ serverName: "secretcorp" })
    expect(tenantResolveCalls).toEqual(["deployment"])
    expect(client.id).toBe(FOREIGN_CLIENT)
    expect(text).not.toContain(CLIENT_SECRET)
    expect(text).not.toContain("pasted-client-id")
  })

  test("a home-tenant server name is not reachable from a deployment bound to another tenant", async () => {
    tenantOutcome = FOREIGN_TENANT
    const { text } = await none({ serverName: "jira" })
    expect(text).not.toContain(CLIENT_SECRET)
  })

  test("an oauth client belonging to another tenant is never joined onto this tenant's server", async () => {
    setRows("mcp_server", [server(SERVER_JIRA, "jira", { oauthClientId: FOREIGN_CLIENT })])
    const { text } = await none()
    expect(text).not.toContain(FOREIGN_CLIENT_SECRET)
    expect(text).not.toContain("foreign-client-id")
  })
})

describe("GET .../mcp-oauth-clients?serverName= — access control and input validation", () => {
  test("401 without a service token", async () => {
    const { response } = await call({ token: null })
    expect(response.status).toBe(401)
    expect(tenantResolveCalls).toHaveLength(0)
  })

  test("401 with the wrong service token", async () => {
    const { response } = await call({ token: "not-the-service-token" })
    expect(response.status).toBe(401)
    expect(tenantResolveCalls).toHaveLength(0)
  })

  test("503 when the operator has configured no service token at all", async () => {
    serviceToken = undefined
    const { response } = await call()
    expect(response.status).toBe(503)
    expect(tenantResolveCalls).toHaveLength(0)
  })

  test("400 for a server name that is empty, over-long, or carries traversal or control bytes", async () => {
    expect((await call({ serverName: "" })).response.status).toBe(400)
    expect((await call({ serverName: "   " })).response.status).toBe(400)
    expect((await call({ serverName: "x".repeat(129) })).response.status).toBe(400)
    expect((await call({ serverName: "../../etc/passwd" })).response.status).toBe(400)
    expect((await call({ serverName: "jira\u0000" })).response.status).toBe(400)
    expect((await call({ serverName: "jira\r\nX-Injected: 1" })).response.status).toBe(400)
  })

  test("400 for a missing, repeated or unknown query parameter", async () => {
    const url = new URL("https://console.example.internal/internal/v1/gateway/mcp-oauth-clients")
    const missing = await GET({
      request: new Request(url, { headers: { authorization: `Bearer ${SERVICE_TOKEN}` } }),
      url,
      params: {},
    } as never)
    expect(missing.status).toBe(400)
    expect((await call({ query: "&serverName=notion" })).response.status).toBe(400)
    expect((await call({ query: "&name=jira" })).response.status).toBe(400)
  })

  test("no response body leaks a stack trace, a file path or a SQL fragment", async () => {
    for (const name of ["jira", "nowhere", "../../etc/passwd"]) {
      const { text } = await call({ serverName: name })
      expect(text).not.toContain("at Object.")
      expect(text).not.toContain("/Users/")
      expect(text).not.toContain("SELECT")
    }
  })
})

const BROKER_CLIENT_SOURCE = join(
  (import.meta as ImportMeta & { dir: string }).dir,
  "../".repeat(6),
  "../gateway/src/routes/mcp_oauth/client.rs",
)

interface RustField {
  readonly rust: string
  readonly wire: string
  readonly optional: boolean
}

function snakeToCamel(value: string): string {
  return value.replace(/_([a-z0-9])/g, (_match, char: string) => char.toUpperCase())
}

function rustStructFields(source: string, structName: string): RustField[] {
  const marker = `struct ${structName} {`
  const start = source.indexOf(marker)
  if (start === -1) throw new Error(`broker struct ${structName} not found in ${BROKER_CLIENT_SOURCE}`)
  const attributesStart = source.lastIndexOf("\n\n", start)
  const attributes = source.slice(attributesStart === -1 ? 0 : attributesStart, start)
  const renameAll = attributes.includes('rename_all = "camelCase"')
  const end = source.indexOf("\n}", start)
  const body = source.slice(start + marker.length, end)

  const fields: RustField[] = []
  let pendingRename: string | undefined
  for (const rawLine of body.split("\n")) {
    const line = rawLine.trim()
    if (line.startsWith("#[serde(")) {
      const rename = /rename\s*=\s*"([^"]+)"/.exec(line)
      pendingRename = rename?.[1]
      continue
    }
    const field = /^(\w+)\s*:\s*(.+?),?$/.exec(line)
    if (!field) continue
    const rust = field[1] as string
    const rustType = field[2] as string
    fields.push({
      rust,
      wire: pendingRename ?? (renameAll ? snakeToCamel(rust) : rust),
      optional: rustType.startsWith("Option<"),
    })
    pendingRename = undefined
  }
  if (fields.length === 0) throw new Error(`broker struct ${structName} parsed to no fields`)
  return fields
}

describe("contract: the broker's WireClient deserialises this response field for field", () => {
  const brokerSource = readFileSync(BROKER_CLIENT_SOURCE, "utf8")

  test("the struct the contract is pinned against is the one the broker actually parses", () => {
    expect(brokerSource).toContain("struct WireClientEnvelope")
    expect(brokerSource).toContain("struct WireClient")
    expect(brokerSource).toContain("{CONSOLE_INTERNAL_PREFIX}/mcp-oauth-clients?serverName={}")
    expect(brokerSource).not.toContain("/tenants/")
  })

  test("every non-optional field the broker reads is present and named identically", async () => {
    const { client } = await only()
    const present = Object.keys(client)
    for (const field of rustStructFields(brokerSource, "WireClient")) {
      if (field.optional) continue
      expect(present).toContain(field.wire)
    }
  })

  test("every optional field the broker reads is either present or absent, never mis-spelled", async () => {
    const { client } = await only()
    const present = new Set(Object.keys(client))
    const wire = new Set(rustStructFields(brokerSource, "WireClient").map((field) => field.wire))
    for (const key of present) {
      expect(wire).toContain(key)
    }
  })

  test("the envelope field the broker unwraps is named data", () => {
    const envelope = rustStructFields(brokerSource, "WireClientEnvelope")
    expect(envelope.map((field) => field.wire)).toEqual(["data"])
  })

  test("registrationMode speaks exactly the vocabulary the broker accepts", async () => {
    const { client } = await only()
    const accepted = [...brokerSource.matchAll(/"(pre_registered|cimd|dcr)" => Some\(Self::/g)].map((match) => match[1])
    expect(accepted).toEqual(["pre_registered", "cimd", "dcr"])
    expect(accepted).toContain(client.registrationMode)
  })

  test("a renamed field on either side fails this test rather than failing closed in production", () => {
    const wire = rustStructFields(brokerSource, "WireClient").map((field) => field.wire)
    expect(wire).toEqual([
      "id",
      "label",
      "issuer",
      "registrationMode",
      "clientId",
      "clientSecret",
      "tokenEndpointAuthMethod",
      "cimdDocumentUrl",
      "redirectUri",
      "defaultScopes",
      "supportsRefreshToken",
      "enabled",
      "serverUrl",
      "mcpServerId",
      "gatewayUrl",
    ])
  })

  test("no field the broker parses without a serde default may be emitted as null", async () => {
    const { client } = await only()
    const defaulted = new Set(
      rustStructFields(brokerSource, "WireClient")
        .filter((field) => field.optional)
        .map((field) => field.wire),
    )
    for (const [key, value] of Object.entries(client)) {
      if (defaulted.has(key)) continue
      expect(value).not.toBeNull()
    }
  })
})
