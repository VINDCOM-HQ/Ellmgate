import { and, asc, eq, inArray } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { agentsMdRoleAssignmentTable, agentsMdTemplateTable, agentsMdUserAssignmentTable } from "#schema"
import { AgentsMd } from "@vindcom/platform-core/schemas/agents-md"

type TenantExecutor = Parameters<Parameters<typeof withTenantDbTransaction>[1]>[0]

export type AgentsMdCandidateTemplate = {
  readonly id: string
  readonly name: string
  readonly content: string
  readonly contentSha256: string
}

export type AgentsMdRoleCandidate = {
  readonly roleId: string
  readonly priority: number
  readonly template: AgentsMdCandidateTemplate
}

export type AgentsMdCandidates = {
  readonly user: AgentsMdCandidateTemplate | null
  readonly roles: readonly AgentsMdRoleCandidate[]
  readonly fallback: AgentsMdCandidateTemplate | null
}

export type EffectiveAgentsMd = {
  readonly templateId: string
  readonly name: string
  readonly sha256: string
  readonly content: string
  readonly source: AgentsMd.Source
  readonly roleId?: string
}

export type ResolveAgentsMdInput = {
  readonly tenantId: string
  readonly userId?: string | null
  readonly matchedRoleIds: readonly string[]
}

const templateColumns = {
  id: agentsMdTemplateTable.id,
  name: agentsMdTemplateTable.name,
  content: agentsMdTemplateTable.content,
  contentSha256: agentsMdTemplateTable.contentSha256,
}

function toEffective(template: AgentsMdCandidateTemplate, source: AgentsMd.Source, roleId?: string): EffectiveAgentsMd {
  return {
    templateId: template.id,
    name: template.name,
    sha256: template.contentSha256,
    content: template.content,
    source,
    ...(roleId ? { roleId } : {}),
  }
}

export function chooseEffectiveAgentsMd(
  candidates: AgentsMdCandidates,
  matchedRoleIds: readonly string[],
): EffectiveAgentsMd | null {
  if (candidates.user) return toEffective(candidates.user, "user")
  const matched = new Set(matchedRoleIds)
  const [winningRole] = candidates.roles
    .filter((candidate) => matched.has(candidate.roleId))
    .sort((a, b) => a.priority - b.priority)
  if (winningRole) return toEffective(winningRole.template, "role", winningRole.roleId)
  if (candidates.fallback) return toEffective(candidates.fallback, "default")
  return null
}

async function loadUserCandidate(
  tx: TenantExecutor,
  tenantId: string,
  userId: string | null | undefined,
): Promise<AgentsMdCandidateTemplate | null> {
  if (!userId) return null
  const [row] = await tx
    .select(templateColumns)
    .from(agentsMdUserAssignmentTable)
    .innerJoin(
      agentsMdTemplateTable,
      and(
        eq(agentsMdTemplateTable.tenantId, agentsMdUserAssignmentTable.tenantId),
        eq(agentsMdTemplateTable.id, agentsMdUserAssignmentTable.templateId),
      ),
    )
    .where(and(eq(agentsMdUserAssignmentTable.tenantId, tenantId), eq(agentsMdUserAssignmentTable.userId, userId)))
    .limit(1)
  return row ?? null
}

async function loadRoleCandidates(
  tx: TenantExecutor,
  tenantId: string,
  matchedRoleIds: readonly string[],
): Promise<AgentsMdRoleCandidate[]> {
  if (matchedRoleIds.length === 0) return []
  const rows = await tx
    .select({
      roleId: agentsMdRoleAssignmentTable.roleId,
      priority: agentsMdRoleAssignmentTable.priority,
      ...templateColumns,
    })
    .from(agentsMdRoleAssignmentTable)
    .innerJoin(
      agentsMdTemplateTable,
      and(
        eq(agentsMdTemplateTable.tenantId, agentsMdRoleAssignmentTable.tenantId),
        eq(agentsMdTemplateTable.id, agentsMdRoleAssignmentTable.templateId),
      ),
    )
    .where(
      and(
        eq(agentsMdRoleAssignmentTable.tenantId, tenantId),
        inArray(agentsMdRoleAssignmentTable.roleId, [...matchedRoleIds]),
      ),
    )
    .orderBy(asc(agentsMdRoleAssignmentTable.priority))
    .limit(1)
  return rows.map((row) => ({
    roleId: row.roleId,
    priority: row.priority,
    template: { id: row.id, name: row.name, content: row.content, contentSha256: row.contentSha256 },
  }))
}

async function loadDefaultCandidate(tx: TenantExecutor, tenantId: string): Promise<AgentsMdCandidateTemplate | null> {
  const [row] = await tx
    .select(templateColumns)
    .from(agentsMdTemplateTable)
    .where(and(eq(agentsMdTemplateTable.tenantId, tenantId), eq(agentsMdTemplateTable.isDefault, true)))
    .limit(1)
  return row ?? null
}

export async function resolveEffectiveAgentsMd(input: ResolveAgentsMdInput): Promise<EffectiveAgentsMd | null> {
  return withTenantDbTransaction(input.tenantId, async (tx) => {
    const user = await loadUserCandidate(tx, input.tenantId, input.userId)
    const roles = user ? [] : await loadRoleCandidates(tx, input.tenantId, input.matchedRoleIds)
    const fallback = user || roles.length > 0 ? null : await loadDefaultCandidate(tx, input.tenantId)
    return chooseEffectiveAgentsMd({ user, roles, fallback }, input.matchedRoleIds)
  })
}

export function toAgentsMdPayload(effective: EffectiveAgentsMd | null): AgentsMd.Payload {
  if (!effective) return null
  return {
    version: AgentsMd.PAYLOAD_VERSION,
    name: effective.name,
    sha256: effective.sha256,
    content: effective.content,
  }
}

export function agentsMdSubjectDigest(effective: EffectiveAgentsMd | null): string {
  return `agentsMd:${effective?.sha256 ?? "none"}`
}
