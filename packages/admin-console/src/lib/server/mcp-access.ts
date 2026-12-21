import { nowMs } from "@vindcom/admin-console-core/clock"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"
import { and, eq } from "drizzle-orm"
import { db, withTenantDbTransaction } from "#db"
import {
  MCP_GRANT_POLICY_VERSION,
  agentPersonaTable,
  integrationAccessKeyTable,
  mcpServerGrantTable,
  mcpServerTable,
  mcpToolGrantTable,
  mcpToolTable,
  userDepartmentMembershipTable,
  userTable,
} from "#schema"
import type { McpCapabilityType, McpCredentialMode, McpPrincipalType, McpToolSeverity } from "#schema"
import { resolveMatchedRoleIdsForSubject } from "./subject-role-resolution"
import {
  parseMcpAnnotationTrust,
  resolveMcpToolSeverity,
  type McpAnnotationTrust,
} from "@vindcom/platform-core/schemas/mcp-tool-severity"
import { EditionLimitState } from "#lib/server/edition-limit-state.ts"
import { McpPersonaAudience } from "#lib/server/mcp-access-persona-audience.ts"

export type McpAccessSubject =
  | {
      readonly tenantId: string
      readonly kind: "user"
      readonly userId: string
      readonly idpGroups?: readonly string[]
      readonly agentPersonaId?: string
    }
  | {
      readonly tenantId: string
      readonly kind: "integration_access_key"
      readonly integrationAccessKeyId: string
      readonly agentPersonaId?: string
    }
  | {
      readonly tenantId: string
      readonly kind: "agent_persona"
      readonly agentPersonaId: string
    }

export type McpAccessDenyReason =
  | "unknown_principal"
  | "principal_disabled"
  | "explicit_deny"
  | "server_denied"
  | "server_not_approved"
  | "tool_blocked"
  | "definition_drift"
  | "not_in_pin"
  | "persona_narrowed"
  | "no_grant"

export type McpAccessUnavailableReason =
  | "user_authorization_required"
  | "credential_unavailable"
  | "server_misconfigured"
  | "server_unreachable"
  | "excluded_by_governance"

export type McpAccessGrantLevel = "tool" | "server" | "none"

export type McpAccessPrincipalStatus = "active" | "unknown" | "disabled"

export interface McpAccessPrincipal {
  readonly principalType: McpPrincipalType
  readonly principalId: string | null
}

export interface McpAccessToolEntry {
  readonly mcpToolId: string
  readonly mcpServerId: string
  readonly wireName: string
  readonly toolName: string
  readonly capabilityType: McpCapabilityType
  readonly definitionHash: string
  readonly severity: McpToolSeverity
  readonly decidedByGrantId: string | null
  readonly decidedByPrincipalType: McpPrincipalType | null
  readonly decidedByLevel: McpAccessGrantLevel
}

export interface McpAccessAllowedTool extends McpAccessToolEntry {}

export interface McpAccessDeniedTool extends McpAccessToolEntry {
  readonly reason: McpAccessDenyReason
}

export interface McpAccessServer {
  readonly mcpServerId: string
  readonly slug: string
  readonly name: string
  readonly credentialMode: McpCredentialMode
  readonly allowedTools: readonly string[]
  readonly definitionHashes: Readonly<Record<string, string>>
  readonly severities: Readonly<Record<string, McpToolSeverity>>
  readonly unavailableReason: McpAccessUnavailableReason | null
}

export interface McpAccessDecision {
  readonly policyVersion: string
  readonly policySource: "mcp_grant"
  readonly principalStatus: McpAccessPrincipalStatus
  readonly principals: readonly McpAccessPrincipal[]
  readonly servers: readonly McpAccessServer[]
  readonly allowedTools: readonly McpAccessAllowedTool[]
  readonly deniedTools: readonly McpAccessDeniedTool[]
}

const PER_PRINCIPAL_CREDENTIAL_MODES: readonly McpCredentialMode[] = ["per_user_oauth", "ema", "identity_forward"]

const PRINCIPAL_SPECIFICITY: readonly McpPrincipalType[] = [
  "user",
  "agent_persona",
  "integration_access_key",
  "department",
  "role",
  "tenant_default",
]

interface PrincipalColumns {
  readonly principalType: McpPrincipalType
  readonly principalUserId: string | null
  readonly principalRoleId: string | null
  readonly principalDepartmentId: string | null
  readonly principalAgentPersonaId: string | null
  readonly principalIntegrationAccessKeyId: string | null
}

interface ServerGrantRow extends PrincipalColumns {
  readonly id: string
  readonly mcpServerId: string
  readonly effect: string
  readonly enabled: boolean
  readonly pinnedCatalogueVersion: number
}

interface ToolGrantRow extends PrincipalColumns {
  readonly id: string
  readonly mcpToolId: string
  readonly effect: string
  readonly enabled: boolean
}

interface ServerRow {
  readonly id: string
  readonly name: string
  readonly slug: string
  readonly enabled: boolean
  readonly approvalState: string
  readonly credentialMode: McpCredentialMode
  readonly annotationTrust?: string | null
}

interface ToolRow {
  readonly id: string
  readonly mcpServerId: string
  readonly capabilityType: McpCapabilityType
  readonly toolName: string
  readonly wireName: string
  readonly definitionHash: string
  readonly approvedDefinitionHash: string | null
  readonly approvalState: string
  readonly driftDetectedAt: Date | null
  readonly removedAt: Date | null
  readonly firstSeenCatalogueVersion: number
  readonly readOnlyHint: boolean | null
  readonly destructiveHint: boolean | null
  readonly severityOverride: McpToolSeverity | null
}

interface RawDecision {
  readonly allowed: boolean
  readonly reason: McpAccessDenyReason | null
  readonly grantId: string | null
  readonly principalType: McpPrincipalType | null
  readonly level: McpAccessGrantLevel
}

function principalKey(principalType: McpPrincipalType, principalId: string | null): string {
  return `${principalType}:${principalId ?? "-"}`
}

function grantPrincipalId(row: PrincipalColumns): string | null {
  switch (row.principalType) {
    case "user":
      return row.principalUserId
    case "role":
      return row.principalRoleId
    case "department":
      return row.principalDepartmentId
    case "agent_persona":
      return row.principalAgentPersonaId
    case "integration_access_key":
      return row.principalIntegrationAccessKeyId
    default:
      return null
  }
}

function specificityRank(principalType: McpPrincipalType): number {
  const index = PRINCIPAL_SPECIFICITY.indexOf(principalType)
  return index === -1 ? PRINCIPAL_SPECIFICITY.length : index
}

function mostSpecific<T extends PrincipalColumns & { id: string }>(rows: readonly T[]): T | undefined {
  return [...rows].sort((left, right) => {
    const byRank = specificityRank(left.principalType) - specificityRank(right.principalType)
    return byRank !== 0 ? byRank : left.id.localeCompare(right.id)
  })[0]
}

function withinIdentity<T extends PrincipalColumns>(rows: readonly T[], identity: ReadonlySet<string>): T[] {
  return rows.filter((row) => identity.has(principalKey(row.principalType, grantPrincipalId(row))))
}

type TrustLookup = (mcpServerId: string) => McpAnnotationTrust

function trustLookup(serverRows: readonly ServerRow[]): TrustLookup {
  const trustById = new Map(serverRows.map((row) => [row.id, parseMcpAnnotationTrust(row.annotationTrust)]))
  return (mcpServerId) => trustById.get(mcpServerId) ?? parseMcpAnnotationTrust(undefined)
}

function severityOf(tool: ToolRow, trustOf: TrustLookup): McpToolSeverity {
  return resolveMcpToolSeverity(tool, trustOf(tool.mcpServerId)).severity
}

function serverIsUsable(server: ServerRow | undefined): server is ServerRow {
  return server !== undefined && server.enabled && server.approvalState === "approved"
}

function serverIsReachableByGrant(
  serverGrants: readonly ServerGrantRow[],
  toolGrants: readonly ToolGrantRow[],
): boolean {
  if (mostSpecific(serverGrants.filter((grant) => grant.effect === "deny"))) return false
  if (mostSpecific(serverGrants.filter((grant) => grant.effect === "allow" && grant.enabled))) return true
  return toolGrants.some((grant) => grant.effect === "allow" && grant.enabled)
}

function unusableServerReason(server: ServerRow, hasLiveTools: boolean): McpAccessUnavailableReason {
  if (hasLiveTools) return "excluded_by_governance"
  return PER_PRINCIPAL_CREDENTIAL_MODES.includes(server.credentialMode)
    ? "user_authorization_required"
    : "server_misconfigured"
}

function toolIsApproved(tool: ToolRow): boolean {
  return tool.approvalState === "approved"
}

function toolHasDrifted(tool: ToolRow): boolean {
  if (tool.driftDetectedAt !== null && tool.driftDetectedAt !== undefined) return true
  return tool.approvedDefinitionHash !== null && tool.approvedDefinitionHash !== tool.definitionHash
}

function decideTool(
  tool: ToolRow,
  server: ServerRow | undefined,
  serverGrants: readonly ServerGrantRow[],
  toolGrants: readonly ToolGrantRow[],
): RawDecision {
  const toolDeny = mostSpecific(toolGrants.filter((grant) => grant.effect === "deny"))
  if (toolDeny) {
    return {
      allowed: false,
      reason: "explicit_deny",
      grantId: toolDeny.id,
      principalType: toolDeny.principalType,
      level: "tool",
    }
  }

  const serverDeny = mostSpecific(serverGrants.filter((grant) => grant.effect === "deny"))
  if (serverDeny) {
    return {
      allowed: false,
      reason: "server_denied",
      grantId: serverDeny.id,
      principalType: serverDeny.principalType,
      level: "server",
    }
  }

  if (!serverIsUsable(server)) {
    return { allowed: false, reason: "server_not_approved", grantId: null, principalType: null, level: "none" }
  }

  if (!toolIsApproved(tool)) {
    return { allowed: false, reason: "tool_blocked", grantId: null, principalType: null, level: "none" }
  }

  if (toolHasDrifted(tool)) {
    return { allowed: false, reason: "definition_drift", grantId: null, principalType: null, level: "none" }
  }

  const toolAllow = mostSpecific(toolGrants.filter((grant) => grant.effect === "allow" && grant.enabled))
  if (toolAllow) {
    return { allowed: true, reason: null, grantId: toolAllow.id, principalType: toolAllow.principalType, level: "tool" }
  }

  const serverAllow = mostSpecific(serverGrants.filter((grant) => grant.effect === "allow" && grant.enabled))
  if (serverAllow) {
    const withinPin = tool.firstSeenCatalogueVersion <= serverAllow.pinnedCatalogueVersion
    return {
      allowed: withinPin,
      reason: withinPin ? null : "not_in_pin",
      grantId: serverAllow.id,
      principalType: serverAllow.principalType,
      level: "server",
    }
  }

  return { allowed: false, reason: "no_grant", grantId: null, principalType: null, level: "none" }
}

function narrowWithPersona(base: RawDecision, lens: RawDecision): RawDecision {
  if (!base.allowed) return base
  if (lens.allowed) return base
  if (lens.reason === "explicit_deny" || lens.reason === "server_denied") return lens
  return {
    allowed: false,
    reason: "persona_narrowed",
    grantId: lens.grantId,
    principalType: "agent_persona",
    level: lens.level,
  }
}

function membershipIsActive(row: { effectiveFrom: Date | null; effectiveTo: Date | null }, now: Date): boolean {
  const from = row.effectiveFrom instanceof Date ? row.effectiveFrom : new Date(String(row.effectiveFrom))
  if (from.getTime() > now.getTime()) return false
  if (row.effectiveTo === null || row.effectiveTo === undefined) return true
  const to = row.effectiveTo instanceof Date ? row.effectiveTo : new Date(String(row.effectiveTo))
  return to.getTime() > now.getTime()
}

function deniedEverything(
  status: McpAccessPrincipalStatus,
  reason: McpAccessDenyReason,
  tools: readonly ToolRow[],
  principals: readonly McpAccessPrincipal[],
  trustOf: TrustLookup,
): McpAccessDecision {
  return {
    policyVersion: MCP_GRANT_POLICY_VERSION,
    policySource: "mcp_grant",
    principalStatus: status,
    principals,
    servers: [],
    allowedTools: [],
    deniedTools: tools.map((tool) => ({
      mcpToolId: tool.id,
      mcpServerId: tool.mcpServerId,
      wireName: tool.wireName,
      toolName: tool.toolName,
      capabilityType: tool.capabilityType,
      definitionHash: tool.definitionHash,
      severity: severityOf(tool, trustOf),
      decidedByGrantId: null,
      decidedByPrincipalType: null,
      decidedByLevel: "none",
      reason,
    })),
  }
}

export async function resolveMcpAccess(subject: McpAccessSubject): Promise<McpAccessDecision> {
  const tenantId = subject.tenantId
  const now = new Date(nowMs())

  const serverRows = (await db()
    .select()
    .from(mcpServerTable)
    .where(eq(mcpServerTable.tenantId, tenantId))) as unknown as ServerRow[]

  const toolRows = (
    (await db().select().from(mcpToolTable).where(eq(mcpToolTable.tenantId, tenantId))) as unknown as ToolRow[]
  ).filter((tool) => tool.removedAt === null || tool.removedAt === undefined)

  const liveTools = [...toolRows].sort((left, right) => left.wireName.localeCompare(right.wireName))
  const trustOf = trustLookup(serverRows)

  const principals: McpAccessPrincipal[] = [{ principalType: "tenant_default", principalId: null }]
  const personaId = subject.kind === "agent_persona" ? subject.agentPersonaId : subject.agentPersonaId
  let personaName: string | undefined

  if (personaId) {
    const personaRows = (await db()
      .select()
      .from(agentPersonaTable)
      .where(and(eq(agentPersonaTable.tenantId, tenantId), eq(agentPersonaTable.id, personaId)))) as unknown as Array<{
      id: string
      name: string
      enabled: boolean
    }>
    const [persona] = await EditionLimitState.effectivePersonaRows(tenantId, personaRows)
    if (!persona) return deniedEverything("unknown", "unknown_principal", liveTools, principals, trustOf)
    if (!persona.enabled) return deniedEverything("disabled", "principal_disabled", liveTools, principals, trustOf)
    principals.push({ principalType: "agent_persona", principalId: personaId })
    personaName = persona.name
  }

  if (subject.kind === "user") {
    const userRows = (await db()
      .select()
      .from(userTable)
      .where(and(eq(userTable.tenantId, tenantId), eq(userTable.id, subject.userId)))) as unknown as Array<{
      id: string
      idpUserId: string
      enabled: boolean
      isOwner: boolean | null
    }>
    const user = userRows[0]
    if (!user) return deniedEverything("unknown", "unknown_principal", liveTools, principals, trustOf)
    if (!user.enabled) return deniedEverything("disabled", "principal_disabled", liveTools, principals, trustOf)
    principals.push({ principalType: "user", principalId: user.id })

    const roleIds = await resolveMatchedRoleIdsForSubject({
      tenantId,
      subjectId: user.idpUserId,
      groups: ReservedGroups.forSubject({ isOwner: user.isOwner, externalGroups: subject.idpGroups }),
    })
    for (const roleId of roleIds) principals.push({ principalType: "role", principalId: roleId })
    if (
      personaName !== undefined &&
      !(await McpPersonaAudience.admits({ tenantId, personaName, userId: user.id, roleIds: [...roleIds] }))
    ) {
      const withoutPersona = principals.filter((entry) => entry.principalType !== "agent_persona")
      return deniedEverything("unknown", "unknown_principal", liveTools, withoutPersona, trustOf)
    }

    const membershipRows = (await db()
      .select()
      .from(userDepartmentMembershipTable)
      .where(
        and(eq(userDepartmentMembershipTable.tenantId, tenantId), eq(userDepartmentMembershipTable.userId, user.id)),
      )) as unknown as Array<{
      userId: string
      departmentId: string
      effectiveFrom: Date | null
      effectiveTo: Date | null
    }>
    for (const membership of membershipRows) {
      if (membership.userId !== user.id) continue
      if (!membershipIsActive(membership, now)) continue
      principals.push({ principalType: "department", principalId: membership.departmentId })
    }
  }

  if (subject.kind === "integration_access_key") {
    const keyRows = (await withTenantDbTransaction(tenantId, (tx) =>
      tx
        .select()
        .from(integrationAccessKeyTable)
        .where(
          and(
            eq(integrationAccessKeyTable.tenantId, tenantId),
            eq(integrationAccessKeyTable.id, subject.integrationAccessKeyId),
          ),
        ),
    )) as unknown as Array<{ id: string; revoked: boolean; expiresAt: Date | null }>
    const key = keyRows[0]
    if (!key) return deniedEverything("unknown", "unknown_principal", liveTools, principals, trustOf)
    const expired = key.expiresAt !== null && key.expiresAt !== undefined && new Date(key.expiresAt) <= now
    if (key.revoked || expired)
      return deniedEverything("disabled", "principal_disabled", liveTools, principals, trustOf)
    principals.push({ principalType: "integration_access_key", principalId: key.id })
  }

  const serverGrantRows = (await db()
    .select()
    .from(mcpServerGrantTable)
    .where(eq(mcpServerGrantTable.tenantId, tenantId))) as unknown as ServerGrantRow[]

  const toolGrantRows = (await db()
    .select()
    .from(mcpToolGrantTable)
    .where(eq(mcpToolGrantTable.tenantId, tenantId))) as unknown as ToolGrantRow[]

  const personaLensActive = Boolean(personaId) && subject.kind !== "agent_persona"
  const identity = new Set(
    principals
      .filter((entry) => !(personaLensActive && entry.principalType === "agent_persona"))
      .map((entry) => principalKey(entry.principalType, entry.principalId)),
  )
  const personaIdentity = new Set(
    personaId ? [principalKey("agent_persona", personaId), principalKey("tenant_default", null)] : [],
  )

  const baseServerGrants = withinIdentity(serverGrantRows, identity)
  const baseToolGrants = withinIdentity(toolGrantRows, identity)
  const lensServerGrants = personaLensActive ? withinIdentity(serverGrantRows, personaIdentity) : []
  const lensToolGrants = personaLensActive ? withinIdentity(toolGrantRows, personaIdentity) : []

  const serverById = new Map(serverRows.map((row) => [row.id, row]))
  const allowedTools: McpAccessAllowedTool[] = []
  const deniedTools: McpAccessDeniedTool[] = []

  for (const tool of liveTools) {
    const server = serverById.get(tool.mcpServerId)
    const base = decideTool(
      tool,
      server,
      baseServerGrants.filter((grant) => grant.mcpServerId === tool.mcpServerId),
      baseToolGrants.filter((grant) => grant.mcpToolId === tool.id),
    )
    const decision = personaLensActive
      ? narrowWithPersona(
          base,
          decideTool(
            tool,
            server,
            lensServerGrants.filter((grant) => grant.mcpServerId === tool.mcpServerId),
            lensToolGrants.filter((grant) => grant.mcpToolId === tool.id),
          ),
        )
      : base

    const entry: McpAccessToolEntry = {
      mcpToolId: tool.id,
      mcpServerId: tool.mcpServerId,
      wireName: tool.wireName,
      toolName: tool.toolName,
      capabilityType: tool.capabilityType,
      definitionHash: tool.definitionHash,
      severity: severityOf(tool, trustOf),
      decidedByGrantId: decision.grantId,
      decidedByPrincipalType: decision.principalType,
      decidedByLevel: decision.level,
    }

    if (decision.allowed) {
      allowedTools.push(entry)
      continue
    }
    deniedTools.push({ ...entry, reason: decision.reason ?? "no_grant" })
  }

  const servers: McpAccessServer[] = []
  for (const server of serverRows) {
    const allowed = allowedTools.filter((entry) => entry.mcpServerId === server.id)
    if (allowed.length === 0) {
      if (!serverIsUsable(server)) continue
      const serverToolIds = new Set(liveTools.filter((tool) => tool.mcpServerId === server.id).map((tool) => tool.id))
      const reachable = serverIsReachableByGrant(
        baseServerGrants.filter((grant) => grant.mcpServerId === server.id),
        baseToolGrants.filter((grant) => serverToolIds.has(grant.mcpToolId)),
      )
      const reachableThroughPersona =
        !personaLensActive ||
        serverIsReachableByGrant(
          lensServerGrants.filter((grant) => grant.mcpServerId === server.id),
          lensToolGrants.filter((grant) => serverToolIds.has(grant.mcpToolId)),
        )
      if (!reachable || !reachableThroughPersona) continue
      servers.push({
        mcpServerId: server.id,
        slug: server.slug,
        name: server.name,
        credentialMode: server.credentialMode,
        allowedTools: [],
        definitionHashes: {},
        severities: {},
        unavailableReason: unusableServerReason(server, serverToolIds.size > 0),
      })
      continue
    }
    servers.push({
      mcpServerId: server.id,
      slug: server.slug,
      name: server.name,
      credentialMode: server.credentialMode,
      allowedTools: allowed.map((entry) => entry.wireName),
      definitionHashes: Object.fromEntries(allowed.map((entry) => [entry.wireName, entry.definitionHash])),
      severities: Object.fromEntries(allowed.map((entry) => [entry.wireName, entry.severity])),
      unavailableReason: null,
    })
  }

  return {
    policyVersion: MCP_GRANT_POLICY_VERSION,
    policySource: "mcp_grant",
    principalStatus: "active",
    principals,
    servers,
    allowedTools,
    deniedTools,
  }
}
