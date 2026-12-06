import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { agentPersonaTable, policyTable, toolPermissionTable } from "#schema"
import { ManagedConfigV2 } from "@vindcom/platform-core/config/managed-config-v2"
import type { AppDefaultAgents } from "@vindcom/platform-core/schemas/app-default-agents"
import { Policy } from "@vindcom/platform-core/schemas/policy"
import {
  callerToolRules,
  type PolicyCaller,
  type ScopedPolicyRow,
  type ScopedToolPermissionRow,
} from "#lib/server/policy-scope.ts"
import { resolveDbUserIdForTenant } from "#lib/server/gateway-user.ts"
import {
  parseActingRoleIdsHeader,
  parseGroupsHeader,
  parsePrincipalHeader,
  resolveEffectiveRoleIds,
} from "#lib/server/gateway-roles.ts"
import { ORGANISATION_DEFAULT_AGENT, resolveDefaultPersona } from "#lib/server/default-persona.ts"
import type { GatewayToolRule } from "./permissions"
import { CONSOLE_SUBJECT_SPACE } from "#lib/server/subject-space.ts"

const WEB_CHAT_APP: AppDefaultAgents.App = "webui"

export type CallerPersona =
  | { readonly kind: "builtIn"; readonly name: string }
  | {
      readonly kind: "persona"
      readonly name: string
      readonly mode: string
      readonly permission: Record<string, string | Record<string, string>> | null
    }
  | { readonly kind: "unavailable"; readonly name: string }

function actionOf(value: unknown): Policy.Action {
  const parsed = Policy.Action.safeParse(value)
  return parsed.success ? parsed.data : "deny"
}

export function orderedGatewayRules(
  toolPermissions: readonly ScopedToolPermissionRow[],
  policies: readonly ScopedPolicyRow[],
  caller: PolicyCaller,
): GatewayToolRule[] {
  return callerToolRules(toolPermissions, policies, caller).map((rule) => ({
    permission: rule.permission,
    pattern: rule.pattern,
    action: actionOf(rule.action),
    intent: "intent" in rule ? rule.intent : undefined,
  }))
}

export async function loadGatewayToolRules(tenantId: string, caller: PolicyCaller): Promise<GatewayToolRule[]> {
  const [toolPermissions, policies] = await Promise.all([
    db().select().from(toolPermissionTable).where(eq(toolPermissionTable.tenantId, tenantId)),
    db().select().from(policyTable).where(eq(policyTable.tenantId, tenantId)),
  ])
  return orderedGatewayRules(toolPermissions, policies, caller)
}

async function callerRoleIds(request: Request, tenantId: string, userId: string): Promise<string[]> {
  const groups = parseGroupsHeader(request.headers.get("x-user-groups"))
  const actingRoleIds = parseActingRoleIdsHeader(request.headers.get("x-ellmgate-acting-role-ids"))
  return resolveEffectiveRoleIds(tenantId, groups, actingRoleIds, parsePrincipalHeader(userId))
}

export async function resolvePolicyCaller(request: Request, tenantId: string, identity: string): Promise<PolicyCaller> {
  const [roleIds, userId] = await Promise.all([
    callerRoleIds(request, tenantId, identity),
    resolveDbUserIdForTenant(tenantId, identity, CONSOLE_SUBJECT_SPACE),
  ])
  return { roleIds, userId }
}

export async function webDefaultPersonaName(tenantId: string): Promise<string | undefined> {
  return (await resolveDefaultPersona(tenantId, WEB_CHAT_APP))?.name
}

const isBuiltInAgent = (name: string): boolean => (ManagedConfigV2.BuiltInAgents as readonly string[]).includes(name)

async function defaultCallerPersona(tenantId: string): Promise<CallerPersona> {
  const persona = await resolveDefaultPersona(tenantId, WEB_CHAT_APP)
  if (!persona) return { kind: "unavailable", name: ORGANISATION_DEFAULT_AGENT }
  return { kind: "persona", name: persona.name, mode: persona.mode, permission: persona.permission }
}

export async function resolveCallerPersona(
  tenantId: string,
  requested: string | null | undefined,
): Promise<CallerPersona> {
  const name = requested?.trim()
  if (!name) return defaultCallerPersona(tenantId)
  const [persona] = await db()
    .select({
      permission: agentPersonaTable.permission,
      mode: agentPersonaTable.mode,
      enabled: agentPersonaTable.enabled,
    })
    .from(agentPersonaTable)
    .where(and(eq(agentPersonaTable.tenantId, tenantId), eq(agentPersonaTable.name, name)))
    .limit(1)
  if (persona) {
    if (!persona.enabled) return { kind: "unavailable", name }
    return {
      kind: "persona",
      name,
      mode: persona.mode,
      permission: persona.permission ?? null,
    }
  }
  return isBuiltInAgent(name) ? { kind: "builtIn", name } : { kind: "unavailable", name }
}

export function personaPermissionOf(caller: CallerPersona): Record<string, string | Record<string, string>> | null {
  return caller.kind === "persona" ? caller.permission : null
}
