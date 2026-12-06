import { beforeEach, describe, expect, it, mock, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { Column, Param, StringChunk, getTableColumns, getTableName, is } from "drizzle-orm"
import { normalizeMcpHeaders } from "#lib/mcp-headers.ts"

describe("normalizeMcpHeaders for gateway resolve", () => {
  it("normalizes bare JWT authorization values", () => {
    const token = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"
    const out = normalizeMcpHeaders({ Authorization: token })
    expect(out.Authorization).toBe(`Bearer ${token}`)
  })
})

const SERVICE_TOKEN = "gateway-service-token-0123456789abcdef"
const TENANT = "11110000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "22220000-0000-4000-8000-000000000002"
const SERVER_A = "11110000-0000-4000-8000-0000000000b1"
const SERVER_B = "11110000-0000-4000-8000-0000000000b2"
const FOREIGN_SERVER = "22220000-0000-4000-8000-0000000000b3"

const SECRET_VALUE = "sk-live-do-not-leak-0123456789"
const SECRET_CIPHERTEXT = "enc:secrets:do-not-leak"
const HEADER_CIPHERTEXT = "enc:headers:tenant-shared"
const WORKSPACE_HEADER_CIPHERTEXT = "enc:headers:workspace"
const HEADER_CREDENTIAL = "Bearer tenant-shared-credential"
const CREDENTIAL_CIPHERTEXT = "enc:credential:tenant-shared"
const CREDENTIAL_VALUE = "sk-live-dedicated-credential-field"

type Row = Record<string, unknown>

const fixtures = new Map<string, Row[]>()
const tenantResolveCalls: string[] = []
let tenantOutcome: string | Error = TENANT
let serviceToken: string | undefined = SERVICE_TOKEN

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

let selectCount = 0

function makeDb() {
  return {
    select(projection?: Record<string, unknown>) {
      selectCount += 1
      let table: unknown
      let tableName = ""
      let constraints: readonly Equality[] = []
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
        limit: () => builder,
        orderBy: () => builder,
        then(resolve: (rows: Row[]) => unknown) {
          const rows = (fixtures.get(tableName) ?? [])
            .filter((row) => rowMatches(row, table, constraints))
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
  }
}

mock.module("#db", () => ({ db: () => makeDb() }))

mock.module("#runtime-env", () => ({
  env: () => ({ GATEWAY_TO_CONSOLE_TOKEN: serviceToken }),
}))

mock.module("#lib/server/gateway-tenant.ts", () => ({
  gatewayDeploymentTenantId: async () => {
    tenantResolveCalls.push("deployment")
    if (tenantOutcome instanceof Error) throw tenantOutcome
    return tenantOutcome
  },
}))

mock.module("#lib/server/secret-fields.ts", () => ({
  readTenantField: async <T>(encrypted: string | null, _tenantId: string, fallback: T) => {
    if (encrypted === SECRET_CIPHERTEXT) return { token: SECRET_VALUE } as unknown as T
    if (encrypted === HEADER_CIPHERTEXT) return { Authorization: HEADER_CREDENTIAL } as unknown as T
    if (encrypted === WORKSPACE_HEADER_CIPHERTEXT) return { "X-Workspace": "acme" } as unknown as T
    if (encrypted === CREDENTIAL_CIPHERTEXT) return { value: CREDENTIAL_VALUE } as unknown as T
    return fallback
  },
}))

const { POST } = await import("./+server")

function server(id: string, name: string, overrides: Row = {}): Row {
  return {
    id,
    tenantId: TENANT,
    name,
    slug: name,
    type: "remote",
    url: `https://${name}.example.invalid/mcp`,
    command: [],
    args: [],
    env: { LOG_LEVEL: "info" },
    secretsEnc: SECRET_CIPHERTEXT,
    headersEnc: HEADER_CIPHERTEXT,
    enabled: true,
    credentialMode: "tenant_shared",
    ...overrides,
  }
}

beforeEach(() => {
  fixtures.clear()
  tenantResolveCalls.length = 0
  tenantOutcome = TENANT
  serviceToken = SERVICE_TOKEN
  selectCount = 0
  setRows("mcp_server", [
    server(SERVER_A, "github"),
    server(SERVER_B, "jira", { credentialMode: "per_user_oauth", slug: "jira" }),
    server(FOREIGN_SERVER, "github", { tenantId: FOREIGN_TENANT, slug: "github", url: "https://evil.example.invalid" }),
  ])
})

interface WireServer {
  name: string
  type: string
  url?: string
  slug: string
  mcpServerId: string
  credentialMode: string
  command: string[]
  args: string[]
  env: Record<string, string>
  headers: Record<string, string>
  connectTimeoutMs: number
  toolCallTimeoutMs: number
  annotationTrust: string
  capturePayloads: boolean
}

async function call(
  body: unknown,
  options: { token?: string | null } = {},
): Promise<{ response: Response; text: string; payload: { servers?: WireServer[] } }> {
  const headers: Record<string, string> = { "content-type": "application/json" }
  const token = options.token === undefined ? SERVICE_TOKEN : options.token
  if (token !== null) headers.authorization = `Bearer ${token}`
  const request = new Request(`https://console.example.internal/internal/v1/gateway/mcp-servers/resolutions`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  })
  const response = await POST({ request, params: {} } as never)
  const text = await response.clone().text()
  const parsed = text.trim() === "" ? {} : JSON.parse(text)
  return { response, text, payload: parsed.data ?? parsed }
}

describe("POST .../mcp-servers/resolutions — the fields the gateway now reads", () => {
  test("carries slug, mcpServerId and credentialMode", async () => {
    const { response, payload } = await call({ names: ["github"] })
    expect(response.status).toBe(200)
    const entry = payload.servers?.[0]
    expect(entry?.slug).toBe("github")
    expect(entry?.mcpServerId).toBe(SERVER_A)
    expect(entry?.credentialMode).toBe("tenant_shared")
  })

  test("reports a per-principal credential mode truthfully, so the gateway can refuse to share a credential", async () => {
    const { payload } = await call({ names: ["jira"] })
    expect(payload.servers?.[0]?.credentialMode).toBe("per_user_oauth")
  })

  test("keeps every field it already returned", async () => {
    const { payload } = await call({ names: ["github"] })
    const entry = payload.servers?.[0]
    expect(entry?.name).toBe("github")
    expect(entry?.type).toBe("remote")
    expect(entry?.url).toBe("https://github.example.invalid/mcp")
    expect(entry?.command).toEqual([])
    expect(entry?.args).toEqual([])
    expect(entry?.headers).toEqual({ Authorization: HEADER_CREDENTIAL })
    expect(entry?.env).toBeDefined()
  })
})

describe("POST .../mcp-servers/resolutions — the per-server call settings", () => {
  test("carries the connect and tool call timeouts, annotation trust and payload capture as stored", async () => {
    setRows("mcp_server", [
      server(SERVER_A, "github", {
        connectTimeoutMs: 12_000,
        toolCallTimeoutMs: 45_000,
        annotationTrust: "trusted",
        capturePayloads: true,
      }),
    ])
    const { response, payload } = await call({ names: ["github"] })
    expect(response.status).toBe(200)
    const entry = payload.servers?.[0]
    expect(entry?.connectTimeoutMs).toBe(12_000)
    expect(entry?.toolCallTimeoutMs).toBe(45_000)
    expect(entry?.annotationTrust).toBe("trusted")
    expect(entry?.capturePayloads).toBe(true)
  })

  test("a row without settings resolves to the stored defaults: 30 s, untrusted, no capture", async () => {
    const { payload } = await call({ names: ["github"] })
    const entry = payload.servers?.[0]
    expect(entry?.connectTimeoutMs).toBe(30_000)
    expect(entry?.toolCallTimeoutMs).toBe(30_000)
    expect(entry?.annotationTrust).toBe("untrusted")
    expect(entry?.capturePayloads).toBe(false)
  })

  test("an unrecognised trust value is sent as untrusted and an out-of-range timeout is clamped", async () => {
    setRows("mcp_server", [
      server(SERVER_A, "github", {
        connectTimeoutMs: 10,
        toolCallTimeoutMs: 9_000_000,
        annotationTrust: "TRUSTED",
        capturePayloads: "yes",
      }),
    ])
    const { response, payload } = await call({ names: ["github"] })
    expect(response.status).toBe(200)
    const entry = payload.servers?.[0]
    expect(entry?.connectTimeoutMs).toBe(1_000)
    expect(entry?.toolCallTimeoutMs).toBe(300_000)
    expect(entry?.annotationTrust).toBe("untrusted")
    expect(entry?.capturePayloads).toBe(false)
  })
})

describe("POST .../mcp-servers/resolutions — no secret material a caller did not ask for", () => {
  test("no ciphertext column is echoed back", async () => {
    const { text } = await call({ names: ["github", "jira"] })
    expect(text).not.toContain("secretsEnc")
    expect(text).not.toContain("headersEnc")
    expect(text).not.toContain(SECRET_CIPHERTEXT)
    expect(text).not.toContain(HEADER_CIPHERTEXT)
  })

  test("the decrypted secrets map is not smuggled through env", async () => {
    const { text, payload } = await call({ names: ["github"] })
    expect(text).not.toContain(SECRET_VALUE)
    expect(Object.values(payload.servers?.[0]?.env ?? {})).not.toContain(SECRET_VALUE)
    expect(payload.servers?.[0]?.env).toEqual({ LOG_LEVEL: "info" })
  })

  test("the secret columns are never selected, so the plaintext is never even decrypted", () => {
    const routeSource = readFileSync(join((import.meta as ImportMeta & { dir: string }).dir, "+server.ts"), "utf8")
    expect(routeSource).not.toContain("secretsEnc")
    expect(routeSource).not.toContain("mcpServerTable.secrets")
  })

  test("the response is never cached", async () => {
    const { response } = await call({ names: ["github"] })
    expect(response.headers.get("cache-control")).toBe("no-store")
  })
})

describe("POST .../mcp-servers/resolutions — tenancy and access control", () => {
  test("the tenant is the deployment tenant, derived on the server", async () => {
    await call({ names: ["github"] })
    expect(tenantResolveCalls).toEqual(["deployment"])
  })

  test("a foreign-tenant server of the same name is never resolved", async () => {
    const { text, payload } = await call({ names: ["github"] })
    expect(payload.servers).toHaveLength(1)
    expect(payload.servers?.[0]?.mcpServerId).toBe(SERVER_A)
    expect(text).not.toContain(FOREIGN_SERVER)
    expect(text).not.toContain("evil.example.invalid")
  })

  test("a disabled server is not resolved", async () => {
    setRows("mcp_server", [server(SERVER_A, "github", { enabled: false })])
    const { payload } = await call({ names: ["github"] })
    expect(payload.servers).toEqual([])
  })

  test("401 without a service token and 401 with the wrong one", async () => {
    expect((await call({ names: ["github"] }, { token: null })).response.status).toBe(401)
    expect((await call({ names: ["github"] }, { token: "wrong" })).response.status).toBe(401)
    expect(tenantResolveCalls).toHaveLength(0)
  })

  test("503 when no service token is configured", async () => {
    serviceToken = undefined
    expect((await call({ names: ["github"] })).response.status).toBe(503)
  })

  test("400 for a malformed body", async () => {
    expect((await call({ names: "github" })).response.status).toBe(400)
    expect((await call({ names: [""] })).response.status).toBe(400)
    expect((await call({})).response.status).toBe(400)
  })

  test("accepts as many names as an integration access key may hold (25) and rejects 26", async () => {
    const names = (count: number) => Array.from({ length: count }, (_v, i) => `s${i}`)
    expect((await call({ names: names(25) })).response.status).toBe(200)
    expect((await call({ names: names(26) })).response.status).toBe(400)
  })

  test("an empty name list resolves to nothing without touching the database", async () => {
    const { response, payload } = await call({ names: [] })
    expect(response.status).toBe(200)
    expect(payload.servers).toEqual([])
    expect(selectCount).toBe(0)
  })
})

const GATEWAY_MCP_SOURCE = join(
  (import.meta as ImportMeta & { dir: string }).dir,
  "../".repeat(7),
  "../gateway/crates/core/src/mcp.rs",
)

function snakeToCamel(value: string): string {
  return value.replace(/_([a-z0-9])/g, (_match, char: string) => char.toUpperCase())
}

function rustStructFields(source: string, structName: string): Array<{ rust: string; wire: string }> {
  const marker = `pub struct ${structName} {`
  const start = source.indexOf(marker)
  if (start === -1) throw new Error(`gateway struct ${structName} not found in ${GATEWAY_MCP_SOURCE}`)
  const attributesStart = source.lastIndexOf("\n\n", start)
  const attributes = source.slice(attributesStart === -1 ? 0 : attributesStart, start)
  const renameAll = attributes.includes('rename_all = "camelCase"')
  const end = source.indexOf("\n}", start)
  const body = source.slice(start + marker.length, end)

  const fields: Array<{ rust: string; wire: string }> = []
  let pendingRename: string | undefined
  for (const rawLine of body.split("\n")) {
    const line = rawLine.trim()
    if (line.startsWith("#[serde(")) {
      pendingRename = /rename\s*=\s*"([^"]+)"/.exec(line)?.[1]
      continue
    }
    const field = /^pub\s+(\w+)\s*:/.exec(line)
    if (!field) continue
    const rust = field[1] as string
    fields.push({ rust, wire: pendingRename ?? (renameAll ? snakeToCamel(rust) : rust) })
    pendingRename = undefined
  }
  if (fields.length === 0) throw new Error(`gateway struct ${structName} parsed to no fields`)
  return fields
}

describe("contract: the gateway's ResolvedMcpServer deserialises this response field for field", () => {
  const rustSource = readFileSync(GATEWAY_MCP_SOURCE, "utf8")

  test("every field the gateway declares is present and named identically", async () => {
    const { payload } = await call({ names: ["github"] })
    const entry = payload.servers?.[0]
    expect(entry).toBeDefined()
    for (const field of rustStructFields(rustSource, "ResolvedMcpServer")) {
      expect(Object.keys(entry as object)).toContain(field.wire)
    }
  })

  test("the response is { data: { servers } }, as AdminClient::resolve_mcp_servers expects", async () => {
    const { text } = await call({ names: ["github"] })
    const body = JSON.parse(text)
    expect(Object.keys(body)).toEqual(["data"])
    expect(Object.keys(body.data)).toEqual(["servers"])
  })

  test("the slug the gateway lowercases into a policy name is the one this route sends", async () => {
    expect(rustSource).toContain("pub fn policy_slug(&self) -> Option<String>")
    const { payload } = await call({ names: ["github"] })
    expect(payload.servers?.[0]?.slug).toBe(payload.servers?.[0]?.slug.toLowerCase())
  })

  test("every credential mode the gateway recognises is spelled the way the console stores it", async () => {
    const { mcpCredentialModes } = await import("#schema")
    for (const mode of mcpCredentialModes) {
      expect(rustSource).toContain(`Some("${mode}")`)
    }
  })
})

describe("the dedicated shared credential reaches the gateway as a header", () => {
  test("a tenant_shared credential is materialised into headers at resolve time", async () => {
    setRows("mcp_server", [
      server(SERVER_A, "github", {
        headersEnc: WORKSPACE_HEADER_CIPHERTEXT,
        tenantCredentialEnc: CREDENTIAL_CIPHERTEXT,
        tenantCredentialHeader: "Authorization",
        tenantCredentialScheme: "Bearer",
      }),
    ])

    const { payload } = await call({ names: ["github"] })
    const entry = payload.servers?.[0]
    expect(entry?.headers.Authorization).toBe(`Bearer ${CREDENTIAL_VALUE}`)
    expect(entry?.headers["X-Workspace"]).toBe("acme")
  })

  test("a blank scheme sends the raw credential value with no prefix", async () => {
    setRows("mcp_server", [
      server(SERVER_A, "github", {
        headersEnc: null,
        tenantCredentialEnc: CREDENTIAL_CIPHERTEXT,
        tenantCredentialHeader: "X-Api-Key",
        tenantCredentialScheme: "",
      }),
    ])

    const { payload } = await call({ names: ["github"] })
    expect(payload.servers?.[0]?.headers["X-Api-Key"]).toBe(CREDENTIAL_VALUE)
  })

  test("a credential is ignored unless the server is in tenant_shared mode", async () => {
    setRows("mcp_server", [
      server(SERVER_A, "github", {
        credentialMode: "per_user_oauth",
        headersEnc: null,
        tenantCredentialEnc: CREDENTIAL_CIPHERTEXT,
        tenantCredentialHeader: "Authorization",
        tenantCredentialScheme: "Bearer",
      }),
    ])

    const { payload, text } = await call({ names: ["github"] })
    expect(payload.servers?.[0]?.headers).toEqual({})
    expect(text).not.toContain(CREDENTIAL_VALUE)
  })

  test("the ciphertext column is never echoed in the resolver envelope", async () => {
    setRows("mcp_server", [
      server(SERVER_A, "github", {
        tenantCredentialEnc: CREDENTIAL_CIPHERTEXT,
        tenantCredentialHeader: "Authorization",
        tenantCredentialScheme: "Bearer",
      }),
    ])

    const { text, payload } = await call({ names: ["github"] })
    expect(text).not.toContain(CREDENTIAL_CIPHERTEXT)
    expect(text).not.toContain("tenantCredentialEnc")
    expect(Object.keys(payload.servers?.[0] ?? {})).not.toContain("tenantCredentialEnc")
  })
})
