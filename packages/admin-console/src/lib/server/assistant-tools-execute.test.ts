import { describe, expect, it, mock } from "bun:test"
import { GLOBAL_ADMINISTRATOR_PERMISSIONS } from "#lib/built-in-roles.ts"
import type { AuthContext } from "#lib/server/auth.ts"
import type { AssistantToolContext } from "#lib/server/assistant-tools.ts"

const queryAssistantUsageSummary = mock(() =>
  Promise.resolve({
    groupBy: "day" as const,
    from: "2025-05-01",
    to: "2025-06-19",
    costUnit: "USD" as const,
    costMicroCentsPerUsd: 100_000_000,
    rows: [],
  }),
)

const resolveAllowedDepartmentIds = mock(() => Promise.resolve(null))

mock.module("#lib/server/assistant-usage-summary.ts", () => ({
  queryAssistantUsageSummary,
}))

import * as __actual_department_auth from "#lib/server/department-auth.ts"
mock.module("#lib/server/department-auth.ts", () => ({
  ...__actual_department_auth,
  resolveAllowedDepartmentIds,
  getMergedPermissionFlags: mock(() => Promise.resolve({ ...GLOBAL_ADMINISTRATOR_PERMISSIONS })),
}))

mock.module("#lib/server/assistant-tool-audit.ts", () => ({
  recordAssistantToolAudit: mock(() => Promise.resolve()),
}))

mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    error: mock(() => undefined),
    info: mock(() => undefined),
    warn: mock(() => undefined),
  },
}))

const { executeAssistantTool } = await import("#lib/server/assistant-tools.ts")

function buildContext(permissionFlags: Record<string, boolean>): AssistantToolContext {
  const auth: AuthContext = {
    tenantId: "tenant-1",
    userId: "user-1",
    email: "admin@test.com",
    roles: ["admin"],
    session: null,
  }

  return {
    auth,
    permissionFlags,
    sessionId: "session-1",
    traceId: "trace-1",
    userId: "user-1",
    requestIp: "127.0.0.1",
  }
}

describe("executeAssistantTool", () => {
  it("runs get_usage_summary when permissionFlags grant usage access", async () => {
    const result = await executeAssistantTool(
      buildContext({ ...GLOBAL_ADMINISTRATOR_PERMISSIONS, view_all_usage: true }),
      "get_usage_summary",
      {},
    )

    expect(queryAssistantUsageSummary).toHaveBeenCalled()
    expect(result).toEqual({
      groupBy: "day",
      from: "2025-05-01",
      to: "2025-06-19",
      costUnit: "USD",
      costMicroCentsPerUsd: 100_000_000,
      rows: [],
    })
  })

  it("rejects get_usage_summary without usage permissions", async () => {
    await expect(executeAssistantTool(buildContext({}), "get_usage_summary", {})).rejects.toMatchObject({ status: 403 })
  })

  it("rejects list_agents without a fleet view permission", async () => {
    await expect(executeAssistantTool(buildContext({ use_agent: true }), "list_agents", {})).rejects.toMatchObject({
      status: 403,
    })
  })
})
