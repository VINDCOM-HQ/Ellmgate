import { beforeEach, describe, expect, it, mock } from "bun:test"
import { GLOBAL_ADMINISTRATOR_PERMISSIONS } from "#lib/built-in-roles.ts"
import { ApiError } from "#lib/server/api-utils.ts"
import {
  buildGettingStartedPayload,
  filterGettingStartedTasks,
  gettingStartedResponseSchema,
} from "#lib/getting-started/tasks.ts"

const TENANT = "a0000000-0000-1000-8000-000000000001"

const state = {
  signedIn: true,
  permissionFlags: {} as Record<string, boolean>,
  completionFlags: {} as Record<string, boolean>,
  computed: [] as Array<{ tenantId: string; flags: Record<string, boolean>; dbUserId: string | undefined }>,
}

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => {
    if (!state.signedIn) throw new ApiError(401, "Missing or invalid authentication")
    return { tenantId: TENANT, userId: "user-1", email: "admin@example.com", roles: ["admin-group"], session: null }
  },
}))

import * as actualDepartmentAuth from "#lib/server/department-auth.ts"
mock.module("#lib/server/department-auth.ts", () => ({
  ...actualDepartmentAuth,
  getMergedPermissionFlags: async () => state.permissionFlags,
}))

import * as actualChatUtils from "#lib/server/chat-utils.ts"
mock.module("#lib/server/chat-utils.ts", () => ({
  ...actualChatUtils,
  resolveUserId: async () => "db-user-1",
}))

mock.module("#lib/getting-started/compute-status.ts", () => ({
  computeGettingStartedStatus: async (
    tenantId: string,
    flags: Record<string, boolean>,
    options: { dbUserId?: string } = {},
  ) => {
    state.computed.push({ tenantId, flags, dbUserId: options.dbUserId })
    return {
      ...buildGettingStartedPayload(filterGettingStartedTasks(flags), state.completionFlags),
      userState: { checklistDismissed: false },
    }
  },
}))

const { GET } = await import("./+server")

async function call(): Promise<Response> {
  const request = new Request("https://console.example.test/api/v1/getting-started")
  return GET({ request, url: new URL(request.url) } as never)
}

const ALL_DONE = {
  "community-license": true,
  models: true,
  personas: true,
  roles: true,
  policies: true,
  agents: true,
  "console-assistant": true,
  mcp: false,
}

describe("GET /api/v1/getting-started", () => {
  beforeEach(() => {
    state.signedIn = true
    state.permissionFlags = { ...GLOBAL_ADMINISTRATOR_PERMISSIONS }
    state.completionFlags = { ...ALL_DONE, "community-license": false, agents: false, "console-assistant": false }
    state.computed = []
  })

  it("answers 401 without a session and computes nothing", async () => {
    state.signedIn = false
    const response = await call()
    expect(response.status).toBe(401)
    expect(state.computed).toEqual([])
  })

  it("computes the caller's own status for their tenant and never lets it be cached", async () => {
    const response = await call()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = gettingStartedResponseSchema.parse(await response.json())
    expect(body.data.setupComplete).toBe(false)
    expect(body.data.summary).toEqual({ total: 8, complete: 4, requiredTotal: 7, requiredComplete: 4 })
    expect(state.computed).toEqual([{ tenantId: TENANT, flags: state.permissionFlags, dbUserId: "db-user-1" }])
  })

  it("lists only the tasks a manage_ai caller can act on, with no gateway or platform task", async () => {
    state.permissionFlags = { console_access: true, manage_ai: true }
    const body = gettingStartedResponseSchema.parse(await (await call()).json())
    expect(body.data.tasks.map((task) => task.id)).toEqual(["models", "personas", "mcp"])
    expect(body.data.summary.requiredTotal).toBe(2)
  })

  it("reports setup complete when every required task is done, whatever a stored gateway flag says", async () => {
    state.completionFlags = { ...ALL_DONE, gateway: false }
    const body = gettingStartedResponseSchema.parse(await (await call()).json())
    expect(body.data.setupComplete).toBe(true)
    expect(body.data.summary.requiredComplete).toBe(7)
  })

  it("treats a caller who can act on no task as set up", async () => {
    state.permissionFlags = { console_access: true, view_configuration: true }
    const body = gettingStartedResponseSchema.parse(await (await call()).json())
    expect(body.data.tasks).toEqual([])
    expect(body.data.setupComplete).toBe(true)
  })
})
