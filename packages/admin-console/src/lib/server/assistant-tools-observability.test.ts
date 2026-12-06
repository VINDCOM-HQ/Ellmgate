import { beforeEach, describe, expect, it, mock } from "bun:test"
import { GLOBAL_ADMINISTRATOR_PERMISSIONS } from "#lib/built-in-roles.ts"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import type {
  AssistantSessionActivityQuery,
  ObservabilityConsoleModule,
} from "@vindcom/platform-core/enterprise-contracts/observability-console"
import type { AuthContext } from "#lib/server/auth.ts"
import type { AssistantToolContext } from "#lib/server/assistant-tools.ts"

const errors: string[] = []
const audits: Array<{ toolName: string; denied: boolean }> = []
let licensed = true
let editionPresent = false
let scopedDepartments: string[] | null = null
const activityQueries: AssistantSessionActivityQuery[] = []

import * as actualLicence from "#lib/server/observability-license.ts"
mock.module("#lib/server/observability-license.ts", () => ({
  ...actualLicence,
  requireSessionObservabilityLicense: async () => {
    if (!licensed) throw new ApiError(403, "This feature requires an Enterprise license.")
  },
  requireExploreObservabilityLicense: async () => {
    if (!licensed) throw new ApiError(403, "This feature requires an Enterprise license.")
  },
}))

import * as actualDepartmentAuth from "#lib/server/department-auth.ts"
mock.module("#lib/server/department-auth.ts", () => ({
  ...actualDepartmentAuth,
  resolveAllowedDepartmentIds: async () => null,
  getMergedPermissionFlags: async () => ({ ...GLOBAL_ADMINISTRATOR_PERMISSIONS }),
}))

mock.module("#lib/server/observability-access.ts", () => ({
  resolveObservabilityAccess: async () => ({ allowedDepartmentIds: scopedDepartments, canViewContent: true }),
}))

mock.module("#lib/server/observability-evidence-access.ts", () => ({
  resolveObservabilityEvidenceAccess: async () => ({ canViewLogs: true, canViewFullAudit: true }),
}))

mock.module("#lib/server/assistant-tool-audit.ts", () => ({
  recordAssistantToolAudit: async (entry: { toolName: string; denied: boolean }) => {
    audits.push({ toolName: entry.toolName, denied: entry.denied })
  },
}))

mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    error: (message: string) => errors.push(message),
    info: () => undefined,
    warn: () => undefined,
  },
}))

const { EnterpriseEditionRequired } = await import("#lib/server/enterprise/errors.ts")
const { ENTERPRISE_EDITION_MESSAGE } = await import("#lib/enterprise-ui/edition-copy.ts")
const unused = async () => Response.json({ data: null })
const presentModule: ObservabilityConsoleModule = {
  sessions: {
    list: unused,
    detail: unused,
    messages: unused,
    assistantActivity: async (query: AssistantSessionActivityQuery) => {
      activityQueries.push(query)
      return []
    },
  },
  traces: { detail: unused },
  dashboards: { list: unused, create: unused, detail: unused, update: unused, remove: unused },
  panels: { query: unused },
  metrics: { query: unused },
  alerts: {
    rules: { list: unused, create: unused, updateFromBody: unused, detail: unused, update: unused, remove: unused },
    events: { resolve: unused },
    evaluate: unused,
  },
  explore: {
    search: unused,
    query: async () => ({
      query: "",
      from: "",
      days: 7,
      sessions: [],
      traces: [],
      logs: [],
      audit: [],
      users: [],
      usage: [],
    }),
  },
  logs: { query: unused },
  retentionPolicy: { get: unused, save: unused },
  backgroundJobs: { start: () => undefined, stop: () => undefined },
}
const actualLoader = await import("#lib/server/enterprise/loaders/observability-console.ts")
mock.module("#lib/server/enterprise/loaders/observability-console.ts", () => ({
  ...actualLoader,
  requireObservabilityConsole: actualLoader.requiredObservabilityConsole(async () => {
    if (editionPresent) return presentModule
    throw new EnterpriseEditionRequired({
      cause: Object.assign(new Error("Cannot find module"), {
        code: "ERR_MODULE_NOT_FOUND",
        specifier: actualLoader.OBSERVABILITY_CONSOLE_SPECIFIER,
      }),
    })
  }),
}))

const { buildAssistantToolsForSdk, executeAssistantTool } = await import("#lib/server/assistant-tools.ts")

function context(): AssistantToolContext {
  const auth: AuthContext = {
    tenantId: "tenant-1",
    userId: "user-1",
    email: "admin@example.com",
    roles: ["admin"],
    session: null,
  }
  return {
    auth,
    permissionFlags: { ...GLOBAL_ADMINISTRATOR_PERMISSIONS },
    sessionId: "s-1",
    traceId: "t-1",
    userId: "user-1",
    requestIp: "127.0.0.1",
  }
}

const OBSERVABILITY_TOOLS = [
  ["search_platform", { query: "alice@example.com" }],
  ["list_session_activity", {}],
] as const

beforeEach(() => {
  errors.length = 0
  audits.length = 0
  licensed = true
  editionPresent = false
  scopedDepartments = null
  activityQueries.length = 0
})

describe("assistant observability tools without the Enterprise edition", () => {
  it.each(OBSERVABILITY_TOOLS)("%s refuses with license_required", async (name, input) => {
    await expect(executeAssistantTool(context(), name, input)).rejects.toMatchObject({
      status: 403,
      code: "license_required",
    })
  })

  it.each(OBSERVABILITY_TOOLS)(
    "%s stays listed and returns a clean refusal without logging an error",
    async (name, input) => {
      const tools = buildAssistantToolsForSdk(context())
      const execute = tools[name]?.execute
      expect(execute).toBeDefined()
      const result = await execute?.(input, { toolCallId: "c-1", messages: [] })
      expect(result).toEqual({ error: ENTERPRISE_EDITION_MESSAGE })
      expect(errors).toEqual([])
      expect(audits).toEqual([{ toolName: name, denied: true }])
    },
  )

  it.each(OBSERVABILITY_TOOLS)("%s keeps the licence check ahead of the edition check", async (name, input) => {
    licensed = false
    await expect(executeAssistantTool(context(), name, input)).rejects.toMatchObject({
      status: 403,
      message: "This feature requires an Enterprise license.",
    })
  })

  it("keeps the permission check ahead of the edition check", async () => {
    const denied = { ...context(), permissionFlags: {} }
    await expect(executeAssistantTool(denied, "search_platform", { query: "x" })).rejects.toMatchObject({
      status: 403,
      message: "Insufficient permissions for this assistant tool",
    })
  })
})

describe("list_session_activity with the Enterprise edition", () => {
  it("scopes the activity to the caller's observability departments like the sessions route", async () => {
    editionPresent = true
    scopedDepartments = ["d-1", "d-2"]
    const departmentViewer = { ...context(), permissionFlags: { view_observability_dashboards: true } }
    await executeAssistantTool(departmentViewer, "list_session_activity", { days: 3, limit: 5 })
    expect(activityQueries).toEqual([{ tenantId: "tenant-1", days: 3, limit: 5, allowedDepartmentIds: ["d-1", "d-2"] }])
  })

  it("leaves the activity unscoped for enterprise-wide callers", async () => {
    editionPresent = true
    await executeAssistantTool(context(), "list_session_activity", {})
    expect(activityQueries[0]?.allowedDepartmentIds).toBeNull()
  })
})
