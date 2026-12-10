import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import * as actualAuth from "#lib/server/auth.ts"
import * as schema from "#schema"

const TENANT = "a1000000-0000-4000-8000-000000000001"
const PERSONA = "b1000000-0000-4000-8000-000000000001"
const SKILL = "b1000000-0000-4000-8000-000000000002"
const COMMAND = "b1000000-0000-4000-8000-000000000003"
const PLUGIN = "b1000000-0000-4000-8000-000000000004"
const SERVER = "b1000000-0000-4000-8000-000000000005"
const TOOL = "b1000000-0000-4000-8000-000000000006"
const OTHER_CLIENT = "b1000000-0000-4000-8000-000000000007"
const HASH = "a".repeat(64)
const NEW_HASH = "b".repeat(64)

type Row = Record<string, unknown>

const state = {
  mayChange: true,
  rows: new Map<object, Row[]>(),
  writes: [] as Array<{ kind: string; table: object; values: Row }>,
  decisions: [] as Row[],
  published: [] as string[],
  skillNameTaken: false,
}

function query(kind: "select" | "update" | "insert" | "delete", initial: object | null) {
  const context: { table: object | null; values: Row } = { table: initial, values: {} }
  const result = (): Row[] => {
    const rows = context.table ? (state.rows.get(context.table) ?? []) : []
    if (kind === "select") return rows
    state.writes.push({ kind, table: context.table ?? {}, values: context.values })
    if (kind === "insert") return [{ ...context.values }]
    return rows.map((row) => ({ ...row, ...context.values }))
  }
  const builder = {
    from: (table: object) => {
      context.table = table
      return builder
    },
    where: () => builder,
    for: () => builder,
    limit: () => builder,
    innerJoin: () => builder,
    orderBy: () => builder,
    set: (values: Row) => {
      context.values = values
      return builder
    },
    values: (values: Row) => {
      context.values = values
      return builder
    },
    returning: () => builder,
    then: (resolve: (rows: Row[]) => unknown, reject: (error: unknown) => unknown) => {
      try {
        return Promise.resolve(resolve(result()))
      } catch (error) {
        return Promise.resolve(reject(error))
      }
    },
  }
  return builder
}

mock.module("#db", () => ({
  db: () => ({
    select: () => query("select", null),
    update: (table: object) => query("update", table),
    insert: (table: object) => query("insert", table),
    delete: (table: object) => query("delete", table),
  }),
  withTenantDbTransaction: async (_tenantId: string, fn: (tx: unknown) => Promise<unknown>) => fn({}),
}))

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireRole: async (_request: Request, permission: string) => {
    if (!state.mayChange) throw new ApiError(403, `missing ${permission}`, "forbidden")
    return { tenantId: TENANT, userId: "u", email: "admin@example.com", roles: [], session: null }
  },
}))

mock.module("#lib/server/config-publisher.ts", () => ({
  ConfigPublisher: { publishConfigChanged: async (_tenantId: string, source: string) => state.published.push(source) },
}))

mock.module("#lib/server/persona-default-guard.ts", () => ({
  PersonaDefaultGuard: { assertAllowed: async () => undefined },
}))

mock.module("#lib/server/assistant-persona.ts", () => ({
  clearConsoleAssistantPersonaIfMatches: async () => undefined,
}))

mock.module("#lib/server/skill-name-conflict.ts", () => ({
  skillNameTaken: async () => state.skillNameTaken,
  isUniqueViolation: () => false,
}))

mock.module("#lib/server/mcp-discovery-store.ts", () => ({
  resolveObserverUserId: async () => "c1000000-0000-4000-8000-000000000001",
}))

mock.module("#lib/server/mcp-discovery-queue.ts", () => ({
  queueMcpDiscoveryForSave: async () => null,
}))

mock.module("#lib/server/mcp-discovery-inventory.ts", () => ({
  applyMcpToolDecision: async (input: Row) => {
    state.decisions.push(input)
    return 1
  },
}))

mock.module("#lib/server/mcp-oauth-client.ts", () => ({
  assertServerIdentityAvailable: async () => undefined,
}))

mock.module("#lib/server/secret-fields.ts", () => ({
  readTenantField: async (_value: unknown, _tenantId: string, fallback: unknown) => fallback,
  encryptTenantField: async () => "sealed",
}))

const { registryContentRestoreTargets } = await import("./registry-content")

function target(resource: string) {
  const found = registryContentRestoreTargets.find((entry) => entry.resource === resource)
  if (!found) throw new Error(`no target ${resource}`)
  return found
}

const ACTOR = { tenantId: TENANT, userId: "u", email: "admin@example.com", roles: [], session: null }

function apply(resource: string, resourceKey: string, values: Row, current: Row | null = {}) {
  return target(resource).apply({
    actor: ACTOR,
    request: new Request("http://localhost/api/v1/console-changes/x/restorations", { method: "POST" }),
    resourceKey,
    values,
    current,
  })
}

async function refusal(promise: Promise<unknown>): Promise<{ status: number; code: string | undefined }> {
  try {
    await promise
    return { status: 0, code: undefined }
  } catch (error) {
    const failure = error as { status?: number; code?: string }
    return { status: failure.status ?? -1, code: failure.code }
  }
}

const MANIFEST = {
  apiVersion: "ellmgate.plugin/v1",
  name: "weather",
  description: "Weather",
  tools: [{ name: "current", description: "Current weather", request: { method: "GET", url: "https://weather.example/current" } }],
}

const PERSONA_ROW = {
  id: PERSONA,
  tenantId: TENANT,
  name: "reviewer",
  description: "Reviews code",
  specialty: null,
  mode: "subagent",
  prompt: "Review carefully",
  color: null,
  hidden: false,
  modelStrategy: "inherit",
  model: null,
  routingRules: [],
  permission: {},
  enabled: true,
}

const SERVER_ROW = {
  id: SERVER,
  tenantId: TENANT,
  name: "docs",
  slug: "docs",
  description: "Docs search",
  type: "remote",
  url: "https://mcp.example.com/sse",
  enabled: true,
  env: {},
  secretsEnc: "sealed-secrets",
  headersEnc: null,
  tenantCredentialEnc: null,
  credentialMode: "none",
  oauthClientId: null,
  resourceIndicator: null,
  requestedScopes: [],
  connectTimeoutMs: 30000,
  toolCallTimeoutMs: 30000,
  annotationTrust: "untrusted",
  capturePayloads: false,
  approvalState: "approved",
}

beforeEach(() => {
  state.mayChange = true
  state.writes = []
  state.decisions = []
  state.published = []
  state.skillNameTaken = false
  state.rows = new Map<object, Row[]>([
    [schema.agentPersonaTable, [PERSONA_ROW]],
    [schema.managedSkillTable, [{ id: SKILL, tenantId: TENANT, name: "lint", description: "Lints", content: "x", disabled: false }]],
    [schema.managedCommandTable, [{ id: COMMAND, tenantId: TENANT, name: "deploy", template: "go", description: null, agent: null, model: null, subtask: null }]],
    [
      schema.declarativePluginTable,
      [{ id: PLUGIN, tenantId: TENANT, name: "weather", description: "", manifest: MANIFEST, allowedHosts: [], secretsEnc: "sealed", enabled: true }],
    ],
    [schema.mcpServerTable, [SERVER_ROW]],
    [
      schema.mcpToolTable,
      [{ id: TOOL, mcpServerId: SERVER, definitionHash: NEW_HASH, approvalState: "pending", approvedDefinitionHash: null }],
    ],
  ])
})

describe("registry and content restore targets", () => {
  it("declares every target of the family with the secrets it never restores", () => {
    expect(registryContentRestoreTargets.map((entry) => entry.resource).sort()).toEqual([
      "agents-md.assignments.roles",
      "agents-md.assignments.users",
      "agents-md.default",
      "agents-md.templates",
      "commands",
      "declarative-plugins",
      "mcp-servers",
      "mcp-servers.tools.approval",
      "personas",
      "skills",
    ])
    expect(target("mcp-servers").secretFields).toEqual(["secrets", "headers", "tenantCredential", "env"])
    expect(target("mcp-servers").fields).not.toContain("env")
    expect(target("declarative-plugins").secretFields).toEqual(["secrets"])
  })

  it("recreates only objects with no dependants and no unrecorded content", () => {
    const recreatable = registryContentRestoreTargets.filter((entry) => entry.recreate).map((entry) => entry.resource)
    expect(recreatable.sort()).toEqual(["agents-md.assignments.users", "commands", "declarative-plugins"])
  })

  it("restores a persona's settings through the edit route's checks and publishes the change", async () => {
    const applied = await apply("personas", PERSONA, { enabled: false, mode: "primary", description: null })
    expect(applied.after).toMatchObject({ enabled: false, mode: "primary", description: null })
    expect(state.writes[0]?.values).toEqual({ enabled: false, mode: "primary", description: null })
    await target("personas").publish(TENANT)
    expect(state.published).toEqual(["personas"])
  })

  it("refuses persona values the current schema rejects", async () => {
    expect(await refusal(apply("personas", PERSONA, { name: "Not Valid!" }))).toEqual({ status: 409, code: "restore_invalid" })
    expect(await refusal(apply("personas", PERSONA, { modelStrategy: "fixed" }))).toEqual({
      status: 409,
      code: "restore_invalid",
    })
    expect(state.writes).toEqual([])
  })

  it("refuses a skill name another skill now holds", async () => {
    state.skillNameTaken = true
    expect(await refusal(apply("skills", SKILL, { name: "lint-2" }))).toEqual({ status: 409, code: "restore_invalid" })
  })

  it("clears nullable command fields and recreates a deleted command under its old id", async () => {
    await apply("commands", COMMAND, { name: "deploy", agent: null })
    expect(state.writes[0]?.values).toEqual({ name: "deploy", agent: null })
    const created = await apply("commands", COMMAND, { name: "deploy", template: "go", subtask: null }, null)
    expect(created.after).toMatchObject({ id: COMMAND, tenantId: TENANT, name: "deploy", template: "go", subtask: null })
  })

  it("keeps plugin secrets and refuses a manifest that no longer matches the plugin name", async () => {
    const applied = await apply("declarative-plugins", PLUGIN, { enabled: false })
    expect(applied.after).toMatchObject({ enabled: false, secretsEnc: "sealed" })
    expect(await refusal(apply("declarative-plugins", PLUGIN, { secrets: { KEY: "x" } }))).toEqual({
      status: 409,
      code: "restore_invalid",
    })
    expect(await refusal(apply("declarative-plugins", PLUGIN, { name: "forecast" }))).toEqual({
      status: 409,
      code: "restore_invalid",
    })
  })

  it("restores MCP server settings, keeping its secrets", async () => {
    const applied = await apply("mcp-servers", SERVER, { enabled: false, connectTimeoutMs: 5000, description: null })
    expect(state.writes[0]?.values).toMatchObject({ enabled: false, connectTimeoutMs: 5000, description: null, approvalState: "approved" })
    expect(state.writes[0]?.values).not.toHaveProperty("secretsEnc")
    expect(applied.after).toMatchObject({ secretsEnc: "sealed-secrets" })
  })

  it("refuses to change an MCP server's OAuth client or credential mode from the history", async () => {
    expect(await refusal(apply("mcp-servers", SERVER, { oauthClientId: OTHER_CLIENT }))).toEqual({
      status: 409,
      code: "restore_invalid",
    })
    expect(await refusal(apply("mcp-servers", SERVER, { credentialMode: "per_user_oauth" }))).toEqual({
      status: 409,
      code: "restore_invalid",
    })
    expect(state.writes).toEqual([])
  })

  it("never re-approves a tool whose definition changed after the recorded approval", async () => {
    expect(await refusal(apply("mcp-servers.tools.approval", TOOL, { approvalState: "approved", approvedDefinitionHash: HASH }))).toEqual({
      status: 409,
      code: "restore_invalid",
    })
    expect(await refusal(apply("mcp-servers.tools.approval", TOOL, { approvalState: "approved" }))).toEqual({
      status: 409,
      code: "restore_invalid",
    })
    expect(state.decisions).toEqual([])
  })

  it("restores an approval recorded for the current definition and a block at any time", async () => {
    await apply("mcp-servers.tools.approval", TOOL, { approvalState: "approved", approvedDefinitionHash: NEW_HASH })
    expect(state.decisions[0]).toMatchObject({ state: "approved", definitionHash: NEW_HASH, serverId: SERVER })
    await apply("mcp-servers.tools.approval", TOOL, { approvalState: "blocked" })
    expect(state.decisions[1]).toMatchObject({ state: "blocked", definitionHash: null })
  })

  it("authorizes exactly like the edit routes and refuses without manage_ai", async () => {
    const request = new Request("http://localhost/x", { method: "POST" })
    state.mayChange = false
    for (const entry of registryContentRestoreTargets) {
      expect(await refusal(entry.authorize(request, ""))).toEqual({ status: 403, code: "forbidden" })
    }
  })
})
