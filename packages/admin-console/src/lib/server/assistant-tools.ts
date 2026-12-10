import { z } from "zod"
import { tool, type ToolSet } from "ai"
import { and, desc, eq, inArray } from "drizzle-orm"
import { db, withTenantDbTransaction } from "#db"
import {
  agentRegistrationTable,
  agentPersonaTable,
  auditTrailTable,
  integrationAccessKeyTable,
  departmentTable,
  llmConfigTable,
  policyTable,
  roleTable,
  userTable,
} from "#schema"
import type { AuthContext } from "#lib/server/auth.ts"
import { ApiError } from "#lib/server/api-utils.ts"
import { getMergedPermissionFlags, resolveAllowedDepartmentIds } from "#lib/server/department-auth.ts"
import { requireObservabilityConsole } from "#lib/server/enterprise/loaders/observability-console.ts"
import { resolveObservabilityAccess } from "#lib/server/observability-access.ts"
import { resolveObservabilityEvidenceAccess } from "#lib/server/observability-evidence-access.ts"
import { getPageHelp, listPageHelpRoutes } from "#lib/page-help.ts"
import { searchConsoleDocumentation } from "#lib/server/assistant-doc-sources.ts"
import { recordAssistantToolAudit } from "#lib/server/assistant-tool-audit.ts"
import {
  requireSessionObservabilityLicense,
  requireExploreObservabilityLicense,
} from "#lib/server/observability-license.ts"
import { queryAssistantUsageSummary } from "#lib/server/assistant-usage-summary.ts"
import { usageToolInputSchema } from "#lib/server/assistant-usage-input.ts"
import { assistantCostResponseMeta, enrichAssistantCostFields } from "#lib/server/usage-cost.ts"
import { logger } from "#lib/server/server-logger.ts"
import {
  AUDIT_TRAIL_VIEW_PERMISSIONS,
  FLEET_VIEW_PERMISSIONS,
  ROLE_DIRECTORY_PERMISSIONS,
  USER_DIRECTORY_PERMISSIONS,
} from "#lib/access-permissions.ts"
import { agentHeartbeatStatus } from "#lib/utils/agent-fleet-status.ts"
import { validationError } from "@vindcom/platform-core/http/api-error"

export type AssistantToolContext = {
  auth: AuthContext
  permissionFlags: Record<string, boolean>
  sessionId: string
  traceId: string
  userId: string
  requestIp: string
}

export type AssistantToolName =
  | "get_page_help"
  | "search_official_docs"
  | "get_usage_summary"
  | "search_platform"
  | "list_agents"
  | "list_users"
  | "list_models"
  | "list_personas"
  | "list_policies"
  | "list_departments"
  | "list_integration_keys"
  | "list_session_activity"
  | "list_roles"
  | "get_audit_trail"

const searchInputSchema = z.object({
  query: z.string().min(1).max(255),
  days: z.number().int().min(1).max(90).default(7),
})

const pageHelpInputSchema = z.object({
  route: z.string().min(1).max(512).optional(),
})

const docsSearchInputSchema = z.object({
  query: z.string().min(1).max(200),
  url: z.string().min(1).max(2048).optional(),
})

const auditInputSchema = z.object({
  limit: z.number().int().min(1).max(200).default(50),
})

const sessionActivityInputSchema = z.object({
  days: z.number().int().min(1).max(30).default(7),
  limit: z.number().int().min(1).max(50).default(20),
})

function formatAssistantToolError(error: unknown): string {
  if (error instanceof ApiError) return error.message
  if (error instanceof z.ZodError) {
    const details = error.issues
      .map((issue) => {
        const path = issue.path.length > 0 ? issue.path.join(".") : "input"
        return `${path}: ${issue.message}`
      })
      .join("; ")
    return `Invalid tool input (${details})`
  }
  return "Tool execution failed"
}

function hasAnyPermission(flags: Record<string, boolean>, keys: string[]): boolean {
  return keys.some((key) => flags[key] === true)
}

function assertToolPermission(ctx: AssistantToolContext, toolName: AssistantToolName): void {
  const flags = ctx.permissionFlags
  switch (toolName) {
    case "get_page_help":
    case "search_official_docs":
    case "list_models":
    case "list_personas":
    case "list_policies":
    case "list_departments":
      return
    case "list_session_activity":
      if (hasAnyPermission(flags, ["view_observability_dashboards", "view_all_usage"])) return
      break
    case "list_agents":
      if (hasAnyPermission(flags, [...FLEET_VIEW_PERMISSIONS])) return
      break
    case "list_integration_keys":
      if (hasAnyPermission(flags, ["manage_ai", "view_configuration"])) return
      break
    case "get_usage_summary":
      if (hasAnyPermission(flags, ["view_all_usage", "view_department_usage", "manage_departments"])) return
      break
    case "search_platform":
      if (hasAnyPermission(flags, ["view_observability_dashboards", "view_operational_logs"])) return
      break
    case "list_users":
      if (hasAnyPermission(flags, [...USER_DIRECTORY_PERMISSIONS])) return
      break
    case "list_roles":
      if (hasAnyPermission(flags, [...ROLE_DIRECTORY_PERMISSIONS])) return
      break
    case "get_audit_trail":
      if (hasAnyPermission(flags, [...AUDIT_TRAIL_VIEW_PERMISSIONS])) return
      break
  }
  throw new ApiError(403, "Insufficient permissions for this assistant tool")
}

export async function createAssistantToolContext(
  auth: AuthContext,
  runtime: { sessionId: string; traceId: string; userId: string; requestIp: string },
): Promise<AssistantToolContext> {
  return {
    auth,
    permissionFlags: await getMergedPermissionFlags(auth),
    sessionId: runtime.sessionId,
    traceId: runtime.traceId,
    userId: runtime.userId,
    requestIp: runtime.requestIp,
  }
}

export async function executeAssistantTool(
  ctx: AssistantToolContext,
  toolName: AssistantToolName,
  input: unknown,
): Promise<unknown> {
  assertToolPermission(ctx, toolName)

  switch (toolName) {
    case "get_page_help": {
      const parsed = pageHelpInputSchema.parse(input)
      if (parsed.route) {
        const entry = getPageHelp(parsed.route)
        return entry ?? { route: parsed.route, title: "Unknown page", summary: "No help content for this route." }
      }
      return { routes: listPageHelpRoutes() }
    }
    case "search_official_docs": {
      const parsed = docsSearchInputSchema.parse(input)
      return searchConsoleDocumentation(ctx.auth.tenantId, parsed)
    }
    case "get_usage_summary": {
      const parsed = usageToolInputSchema.parse(input)
      const allowedDepartmentIds = await resolveAllowedDepartmentIds(ctx.auth)
      return queryAssistantUsageSummary(ctx.auth.tenantId, allowedDepartmentIds, parsed)
    }
    case "search_platform": {
      await requireExploreObservabilityLicense(ctx.auth.tenantId)
      const parsed = searchInputSchema.parse(input)
      const { allowedDepartmentIds } = await resolveObservabilityAccess(ctx.auth)
      const { canViewLogs, canViewFullAudit } = await resolveObservabilityEvidenceAccess(ctx.auth)
      const observability = await requireObservabilityConsole()
      return observability.explore.query({
        tenantId: ctx.auth.tenantId,
        query: parsed.query,
        days: parsed.days,
        allowedDepartmentIds,
        canViewLogs,
        canViewFullAudit,
      })
    }
    case "list_agents": {
      const agents = await db()
        .select({
          id: agentRegistrationTable.id,
          userEmail: userTable.email,
          agentType: agentRegistrationTable.agentType,
          agentVersion: agentRegistrationTable.agentVersion,
          lastHeartbeatAt: agentRegistrationTable.lastHeartbeatAt,
          sessionCount: agentRegistrationTable.sessionCount,
        })
        .from(agentRegistrationTable)
        .leftJoin(userTable, eq(agentRegistrationTable.userId, userTable.id))
        .where(eq(agentRegistrationTable.tenantId, ctx.auth.tenantId))
        .orderBy(desc(agentRegistrationTable.lastHeartbeatAt))
        .limit(100)
      const now = Date.now()
      return {
        agents: agents.map((agent) => ({
          ...agent,
          isOnline: agentHeartbeatStatus(agent.lastHeartbeatAt, now) === "online",
        })),
      }
    }
    case "list_users": {
      const users = await db()
        .select({
          id: userTable.id,
          email: userTable.email,
          displayName: userTable.displayName,
          enabled: userTable.enabled,
        })
        .from(userTable)
        .where(eq(userTable.tenantId, ctx.auth.tenantId))
        .limit(100)
      return { users }
    }
    case "list_models": {
      const models = await db()
        .select({
          id: llmConfigTable.id,
          providerId: llmConfigTable.providerId,
          modelId: llmConfigTable.modelId,
          enabled: llmConfigTable.enabled,
          allowedRoleIds: llmConfigTable.allowedRoleIds,
          pricing: llmConfigTable.pricing,
        })
        .from(llmConfigTable)
        .where(eq(llmConfigTable.tenantId, ctx.auth.tenantId))
      return {
        models: models.map((model) => ({
          id: model.id,
          providerId: model.providerId,
          modelId: model.modelId,
          enabled: model.enabled,
          allowedRoleIds: model.allowedRoleIds,
          pricing: model.pricing,
        })),
      }
    }
    case "list_policies": {
      const policies = await db()
        .select({
          id: policyTable.id,
          name: policyTable.name,
          type: policyTable.type,
          enabled: policyTable.enabled,
          priority: policyTable.priority,
        })
        .from(policyTable)
        .where(eq(policyTable.tenantId, ctx.auth.tenantId))
        .limit(100)
      return { policies }
    }
    case "list_personas": {
      const personas = await db()
        .select({
          id: agentPersonaTable.id,
          name: agentPersonaTable.name,
          description: agentPersonaTable.description,
          mode: agentPersonaTable.mode,
          modelStrategy: agentPersonaTable.modelStrategy,
          model: agentPersonaTable.model,
          enabled: agentPersonaTable.enabled,
          hidden: agentPersonaTable.hidden,
          routingRules: agentPersonaTable.routingRules,
        })
        .from(agentPersonaTable)
        .where(eq(agentPersonaTable.tenantId, ctx.auth.tenantId))
        .orderBy(desc(agentPersonaTable.updatedAt))
        .limit(100)
      return {
        personas: personas.map((persona) => ({
          id: persona.id,
          name: persona.name,
          description: persona.description,
          mode: persona.mode,
          modelStrategy: persona.modelStrategy,
          model: persona.model,
          enabled: persona.enabled,
          hidden: persona.hidden,
          routingRuleCount: Array.isArray(persona.routingRules) ? persona.routingRules.length : 0,
        })),
      }
    }
    case "list_departments": {
      const flags = ctx.permissionFlags
      const conditions = [eq(departmentTable.tenantId, ctx.auth.tenantId)]
      if (!flags.view_all_usage && !flags.manage_departments && flags.view_department_usage) {
        const allowedDepartmentIds = await resolveAllowedDepartmentIds(ctx.auth)
        if (allowedDepartmentIds) {
          conditions.push(inArray(departmentTable.id, allowedDepartmentIds))
        }
      }
      const departments = await db()
        .select({
          id: departmentTable.id,
          name: departmentTable.name,
          code: departmentTable.code,
          costCentre: departmentTable.costCentre,
          status: departmentTable.status,
          parentDepartmentId: departmentTable.parentDepartmentId,
          path: departmentTable.path,
        })
        .from(departmentTable)
        .where(and(...conditions))
        .orderBy(departmentTable.path)
        .limit(100)
      return { departments }
    }
    case "list_integration_keys": {
      const keys = await withTenantDbTransaction(ctx.auth.tenantId, (tx) =>
        tx
          .select({
            id: integrationAccessKeyTable.id,
            label: integrationAccessKeyTable.label,
            actingUserId: integrationAccessKeyTable.actingUserId,
            assignedUserId: integrationAccessKeyTable.assignedUserId,
            agentRegistrationId: integrationAccessKeyTable.agentRegistrationId,
            roleIds: integrationAccessKeyTable.roleIds,
            allowedModelIds: integrationAccessKeyTable.allowedModelIds,
            expiresAt: integrationAccessKeyTable.expiresAt,
            revoked: integrationAccessKeyTable.revoked,
            rateLimitRpm: integrationAccessKeyTable.rateLimitRpm,
            createdAt: integrationAccessKeyTable.createdAt,
          })
          .from(integrationAccessKeyTable)
          .where(eq(integrationAccessKeyTable.tenantId, ctx.auth.tenantId))
          .orderBy(desc(integrationAccessKeyTable.createdAt))
          .limit(100),
      )
      return { keys }
    }
    case "list_session_activity": {
      await requireSessionObservabilityLicense(ctx.auth.tenantId)
      const parsed = sessionActivityInputSchema.parse(input)
      const observability = await requireObservabilityConsole()
      const sessions = await observability.sessions.assistantActivity({
        tenantId: ctx.auth.tenantId,
        days: parsed.days,
        limit: parsed.limit,
        allowedDepartmentIds: (await resolveObservabilityAccess(ctx.auth)).allowedDepartmentIds,
      })
      return {
        days: parsed.days,
        ...assistantCostResponseMeta(),
        sessions: sessions.map((session) => enrichAssistantCostFields(session as Record<string, unknown>)),
      }
    }
    case "list_roles": {
      const roles = await db()
        .select({
          id: roleTable.id,
          name: roleTable.name,
          permissions: roleTable.permissions,
        })
        .from(roleTable)
        .where(eq(roleTable.tenantId, ctx.auth.tenantId))
      return { roles }
    }
    case "get_audit_trail": {
      const parsed = auditInputSchema.parse(input)
      const rows = await db()
        .select({
          action: auditTrailTable.action,
          resource: auditTrailTable.resource,
          resourceId: auditTrailTable.resourceId,
          actorEmail: auditTrailTable.actorEmail,
          createdAt: auditTrailTable.createdAt,
        })
        .from(auditTrailTable)
        .where(eq(auditTrailTable.tenantId, ctx.auth.tenantId))
        .orderBy(desc(auditTrailTable.createdAt))
        .limit(parsed.limit)
      return { entries: rows }
    }
    default:
      throw validationError("name", "Unknown assistant tool")
  }
}

export const ASSISTANT_TOOL_DEFINITIONS: Record<
  AssistantToolName,
  { description: string; parameters: z.ZodType<unknown> }
> = {
  get_page_help: {
    description: "Get help text for an admin console route, or list known routes when route is omitted.",
    parameters: pageHelpInputSchema,
  },
  search_official_docs: {
    description:
      "Search the official Ellmgate documentation at https://docs.ellmgate.ai and list pinned pages saved on the Console Assistant page. Pass url to read one saved page. Cite only returned URLs.",
    parameters: docsSearchInputSchema,
  },
  get_usage_summary: {
    description:
      "Summarize token usage and cost for a date range. Omit from/to to use the last 30 days (YYYY-MM-DD). groupBy: day, model, user, agent, or department. Returns costUsd (USD) and costMicroCents per row.",
    parameters: usageToolInputSchema,
  },
  search_platform: {
    description: "Search sessions, traces, logs, audit events, users, and usage by keyword.",
    parameters: searchInputSchema,
  },
  list_agents: {
    description: "List registered agents and online status.",
    parameters: z.object({}),
  },
  list_users: {
    description: "List tenant users (admin only).",
    parameters: z.object({}),
  },
  list_models: {
    description: "List configured LLM models without secrets.",
    parameters: z.object({}),
  },
  list_personas: {
    description: "List managed agent personas with model strategy and routing rule counts (no full prompts).",
    parameters: z.object({}),
  },
  list_policies: {
    description: "List permission policies.",
    parameters: z.object({}),
  },
  list_departments: {
    description: "List departments for chargeback hierarchy (scoped to your department access when limited).",
    parameters: z.object({}),
  },
  list_integration_keys: {
    description: "List integration API keys (metadata only, admin).",
    parameters: z.object({}),
  },
  list_session_activity: {
    description:
      "List recent LLM sessions with token totals and usage source (WebUI, console assistant, agents). Each session includes costUsd (USD); prefer costUsd over costMicroCents.",
    parameters: sessionActivityInputSchema,
  },
  list_roles: {
    description: "List RBAC roles and permission flags (admin only).",
    parameters: z.object({}),
  },
  get_audit_trail: {
    description: "List recent audit trail entries (admin only).",
    parameters: auditInputSchema,
  },
}

export function buildAssistantToolsForSdk(
  ctx: AssistantToolContext,
  onToolStart?: (toolName: AssistantToolName) => void,
): ToolSet {
  const entries = Object.entries(ASSISTANT_TOOL_DEFINITIONS) as Array<
    [AssistantToolName, (typeof ASSISTANT_TOOL_DEFINITIONS)[AssistantToolName]]
  >
  return Object.fromEntries(
    entries.map(([name, definition]) => [
      name,
      tool({
        description: definition.description,
        inputSchema: definition.parameters,
        execute: async (input: unknown) => {
          onToolStart?.(name)
          try {
            const result = await executeAssistantTool(ctx, name, input)
            await recordAssistantToolAudit({
              auth: ctx.auth,
              userId: ctx.userId,
              sessionId: ctx.sessionId,
              traceId: ctx.traceId,
              toolName: name,
              denied: false,
              requestIp: ctx.requestIp,
            })
            return result
          } catch (error) {
            if (!(error instanceof ApiError && error.status === 403)) {
              logger.error("assistant tool execution failed", {
                toolName: name,
                error,
              })
            }
            if (error instanceof ApiError && error.status === 403) {
              await recordAssistantToolAudit({
                auth: ctx.auth,
                userId: ctx.userId,
                sessionId: ctx.sessionId,
                traceId: ctx.traceId,
                toolName: name,
                denied: true,
                requestIp: ctx.requestIp,
              })
            }
            return { error: formatAssistantToolError(error) }
          }
        },
      }),
    ]),
  )
}
