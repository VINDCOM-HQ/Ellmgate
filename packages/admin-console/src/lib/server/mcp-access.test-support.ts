import { mock } from "bun:test"
import { getTableName } from "drizzle-orm"

export const HOME_TENANT = "11110000-0000-4000-8000-000000000001"
export const USER_ID = "11110000-0000-4000-8000-0000000000a1"
export const OTHER_USER_ID = "11110000-0000-4000-8000-0000000000a2"
export const ROLE_ID = "11110000-0000-4000-8000-0000000000d1"
export const DEPARTMENT_ID = "11110000-0000-4000-8000-0000000000e1"
export const PERSONA_ID = "11110000-0000-4000-8000-0000000000f1"
export const KEY_ID = "11110000-0000-4000-8000-0000000000f9"
export const SERVER_A = "11110000-0000-4000-8000-0000000000b1"
export const SERVER_B = "11110000-0000-4000-8000-0000000000b2"
export const TOOL_A1 = "11110000-0000-4000-8000-0000000000c1"
export const TOOL_A2 = "11110000-0000-4000-8000-0000000000c2"
export const TOOL_B1 = "11110000-0000-4000-8000-0000000000c3"
export const HASH = "a".repeat(64)

export type Row = Record<string, unknown>

const fixtures = new Map<string, Row[]>()

export function setRows(table: string, rows: Row[]): void {
  fixtures.set(table, rows)
}

function makeDb() {
  return {
    select(projection?: Record<string, { name?: string }>) {
      let tableName = ""
      const builder: Record<string, unknown> = {
        from(table: unknown) {
          tableName = getTableName(table as never)
          return builder
        },
        where() {
          return builder
        },
        innerJoin() {
          return builder
        },
        orderBy() {
          return builder
        },
        limit() {
          return builder
        },
        then(resolve: (rows: Row[]) => unknown, reject?: (e: unknown) => unknown) {
          try {
            const rows = (fixtures.get(tableName) ?? []).map((row) => {
              if (!projection) return { ...row }
              const picked: Row = {}
              for (const key of Object.keys(projection)) picked[key] = row[key]
              return picked
            })
            return Promise.resolve(resolve(rows))
          } catch (error) {
            return reject ? Promise.resolve(reject(error)) : Promise.reject(error)
          }
        },
      }
      return builder
    },
  }
}

mock.module("#db", () => ({
  db: () => makeDb(),
  withTenantDbTransaction: async (_tenantId: string, fn: (tx: ReturnType<typeof makeDb>) => Promise<unknown>) =>
    fn(makeDb()),
}))

export const { resolveMcpAccess } = await import("./mcp-access")

export function user(overrides: Row = {}): Row {
  return {
    id: USER_ID,
    tenantId: HOME_TENANT,
    idpUserId: "idp:home",
    entraObjectId: "idp:home",
    email: "home@ellmgate.invalid",
    enabled: true,
    ...overrides,
  }
}

export function server(id: string, overrides: Row = {}): Row {
  return {
    id,
    tenantId: HOME_TENANT,
    name: `server-${id.slice(-2)}`,
    slug: `server-${id.slice(-2)}`,
    enabled: true,
    approvalState: "approved",
    credentialMode: "none",
    ...overrides,
  }
}

export function tool(id: string, serverId: string, name: string, overrides: Row = {}): Row {
  return {
    id,
    tenantId: HOME_TENANT,
    mcpServerId: serverId,
    capabilityType: "tool",
    toolName: name,
    wireName: `srv__${name}`,
    definitionHash: HASH,
    approvedDefinitionHash: HASH,
    approvalState: "approved",
    driftDetectedAt: null,
    removedAt: null,
    firstSeenCatalogueVersion: 1,
    readOnlyHint: null,
    destructiveHint: null,
    severityOverride: null,
    ...overrides,
  }
}

export function serverGrant(id: string, overrides: Row): Row {
  return {
    id,
    tenantId: HOME_TENANT,
    mcpServerId: SERVER_A,
    principalType: "tenant_default",
    principalUserId: null,
    principalRoleId: null,
    principalDepartmentId: null,
    principalAgentPersonaId: null,
    principalIntegrationAccessKeyId: null,
    effect: "allow",
    enabled: true,
    pinnedCatalogueHash: HASH,
    pinnedCatalogueVersion: 5,
    ...overrides,
  }
}

export function toolGrant(id: string, overrides: Row): Row {
  return {
    id,
    tenantId: HOME_TENANT,
    mcpToolId: TOOL_A1,
    principalType: "tenant_default",
    principalUserId: null,
    principalRoleId: null,
    principalDepartmentId: null,
    principalAgentPersonaId: null,
    principalIntegrationAccessKeyId: null,
    effect: "allow",
    enabled: true,
    ...overrides,
  }
}

export const homeSubject = { tenantId: HOME_TENANT, kind: "user", userId: USER_ID } as const

export function resetFixtures(): void {
  fixtures.clear()
  setRows("user", [user()])
  setRows("agent_persona", [])
  setRows("integration_access_key", [])
  setRows("role", [])
  setRows("role_subject_assignment", [])
  setRows("user_department_membership", [])
  setRows("mcp_server", [server(SERVER_A), server(SERVER_B)])
  setRows("mcp_tool", [
    tool(TOOL_A1, SERVER_A, "create_issue"),
    tool(TOOL_A2, SERVER_A, "delete_repo"),
    tool(TOOL_B1, SERVER_B, "search"),
  ])
  setRows("mcp_server_grant", [])
  setRows("mcp_tool_grant", [])
}

export function wireNames(entries: ReadonlyArray<{ wireName: string }>): string[] {
  return entries.map((entry) => entry.wireName).sort()
}
