import { beforeEach, describe, expect, it, mock } from "bun:test"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const SUBJECT = "local-subject-of-the-caller"
const CALLER_ROW = "e0000000-0000-4000-8000-0000000000c1"
const COLLEAGUE = "e0000000-0000-4000-8000-0000000000c2"

let flags: Record<string, boolean> = {}
let actorRow: string | null = CALLER_ROW

mock.module("#lib/server/department-auth.ts", () => ({
  getMergedPermissionFlags: async () => flags,
  resolveAllowedDepartmentIds: async () => ["d0000000-0000-4000-8000-000000000001"],
}))
mock.module("#lib/server/observability-access.ts", () => ({
  listUserIdsInDepartments: async () => [COLLEAGUE],
}))
mock.module("#lib/server/actor-user.ts", () => ({
  resolveActorUserId: async () => actorRow,
}))

const { resolveUserDirectoryUserIds } = await import("./user-directory-scope")

const auth = { tenantId: TENANT, userId: SUBJECT, email: "caller@corp.example", roles: [], session: null }

describe("user directory scope", () => {
  beforeEach(() => {
    flags = { console_access: true, manage_security: true }
    actorRow = CALLER_ROW
  })

  it("is directory wide for a caller who may read the whole directory", async () => {
    flags = { console_access: true, view_configuration: true }
    expect(await resolveUserDirectoryUserIds(auth)).toBeNull()
  })

  it("holds the caller's own user row, not the sign-in subject, beside their department members", async () => {
    const scope = await resolveUserDirectoryUserIds(auth)
    expect(scope).not.toBeNull()
    expect([...(scope ?? [])].sort()).toEqual([CALLER_ROW, COLLEAGUE].sort())
    expect(scope?.has(SUBJECT)).toBe(false)
  })

  it("holds only the department members when the caller has no user row", async () => {
    actorRow = null
    expect([...((await resolveUserDirectoryUserIds(auth)) ?? [])]).toEqual([COLLEAGUE])
  })
})
