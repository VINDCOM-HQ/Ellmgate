import { describe, expect, it, mock, beforeEach } from "bun:test"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const USER = "b0000000-0000-1000-8000-000000000002"

let dismissed = false
let authSession: { csrfToken: string } | null

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => ({
    tenantId: TENANT,
    userId: "idp-user-1",
    email: "admin@example.com",
    roles: ["admin-group"],
    session: authSession,
  }),
  validateCsrf: () => undefined,
}))

mock.module("#lib/server/chat-utils.ts", () => ({
  resolveUserId: async () => USER,
}))

const audits: Array<{
  resource?: string
  resourceId?: string
  action?: string
  forceLog?: boolean
  details?: unknown
}> = []
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (
    _auth: unknown,
    _request: Request,
    _status: number,
    options?: { resource?: string; resourceId?: string; action?: string; forceLog?: boolean; details?: unknown },
  ) => {
    audits.push({ ...options })
  },
}))

mock.module("#lib/getting-started/sync-progress.ts", () => ({
  dismissGettingStartedChecklist: async () => {
    dismissed = true
  },
}))

describe("POST /api/v1/getting-started/dismissal", () => {
  beforeEach(() => {
    dismissed = false
    authSession = { csrfToken: "csrf-token" }
  })

  it("persists checklist dismissal for the authenticated user", async () => {
    const { POST } = await import("./+server")
    const response = await POST({
      request: new Request("http://localhost/api/v1/getting-started/dismissal", {
        method: "POST",
        headers: { "x-csrf-token": "csrf-token" },
      }),
    } as never)
    expect(response.status).toBe(200)
    expect(dismissed).toBe(true)
    expect(audits).toEqual([
      {
        resource: "getting_started_checklist",
        resourceId: USER,
        action: "getting_started.dismiss",
        forceLog: true,
        details: { dismissed: true, change: { v: 1, fields: ["dismissed"], masked: [] } },
      },
    ])
  })
})
