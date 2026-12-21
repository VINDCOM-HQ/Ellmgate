import { describe, it, expect, mock, beforeEach } from "bun:test"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import {
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  createFakeDb,
} from "#lib/server/route-access.test-fixture.ts"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualAudit from "#lib/server/audit.ts"
import * as actualPublisher from "#lib/server/config-publisher.ts"
import * as actualDepartmentAuth from "#lib/server/department-auth.ts"
import * as actualIdentityProviderLicence from "#lib/server/identity-provider-licence.ts"

const access = createAccessSimulator()
const ROLE_ID = "11111111-0000-4000-8000-000000000001"

const fake = createFakeDb({
  role: [
    {
      id: ROLE_ID,
      tenantId: HOME_TENANT_ID,
      name: "Console operators",
      isSystem: false,
      applicability: "explicit_groups",
      permissions: { console_access: true, view_fleet: true },
      entraGroupIds: ["grp-ops"],
      idpGroupIds: ["grp-ops"],
    },
  ],
})

type RoleChange = { id: string; permissions?: Record<string, unknown>; idpGroupIds?: string[] }

let changes: Array<RoleChange | { removedRole: string }> = []
let lastHolder = false
let locked = false
let guardedUnderLock: boolean[] = []

mock.module("#lib/server/console-access-holders.ts", () => ({
  ConsoleAccessHolders: {
    serialise: async <T>(_tenantId: string, work: (tx: unknown) => Promise<T>): Promise<T> => {
      locked = true
      try {
        return await work(fake.db())
      } finally {
        locked = false
      }
    },
    guard: async (_tenantId: string, change: (state: null) => RoleChange | { removedRole: string }) => {
      guardedUnderLock.push(locked)
      changes.push(change(null))
      if (lastHolder) throw new ApiError(409, "nobody could sign in", "console_access_last_holder")
    },
    withRole: (next: RoleChange) => () => next,
    withoutRole: (id: string) => () => ({ removedRole: id }),
    withoutUser: () => () => null,
  },
}))
mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
mock.module("#lib/server/department-auth.ts", () => ({
  ...actualDepartmentAuth,
  requireAnyPermission: access.requireAnyPermission,
  getMergedPermissionFlags: access.getMergedPermissionFlags,
}))
mock.module("#lib/server/audit.ts", () => ({ ...actualAudit, auditLog: async () => undefined }))
mock.module("#lib/server/config-publisher.ts", () => ({
  ...actualPublisher,
  ConfigPublisher: { ...actualPublisher.ConfigPublisher, publishConfigChanged: () => undefined },
}))
mock.module("#db", () => ({ db: fake.db }))
mock.module("#lib/server/identity-provider-licence.ts", () => ({
  ...actualIdentityProviderLicence,
  requireIdentityProviderLicence: async () => undefined,
}))

const { PATCH, DELETE } = await import("./+server")

function call(handler: unknown, method: string, body?: unknown): Promise<Response> {
  const request = new Request(`https://console.test/api/v1/roles/${ROLE_ID}`, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return (handler as (event: unknown) => Promise<Response>)({ request, params: { id: ROLE_ID } })
}

describe("role edits keep someone able to sign in to the console", () => {
  beforeEach(() => {
    access.signIn(adminPrincipal())
    changes = []
    lastHolder = false
    guardedUnderLock = []
  })

  it("re-checks the last holders inside the serialised transaction that writes the change", async () => {
    await call(PATCH, "PATCH", { permissions: { view_fleet: true, console_access: true } })
    await call(DELETE, "DELETE")
    expect(guardedUnderLock).toEqual([true, true])
  })

  it("checks the role as it would be after removing console_access, and refuses with 409", async () => {
    lastHolder = true
    const response = await call(PATCH, "PATCH", { permissions: { view_fleet: true } })
    expect(response.status).toBe(409)
    expect(changes).toHaveLength(1)
    expect((changes[0] as RoleChange).permissions?.console_access).toBeUndefined()
    expect((changes[0] as RoleChange).id).toBe(ROLE_ID)
  })

  it("checks the pending group mapping, so unassigning the last holder's group is caught too", async () => {
    lastHolder = true
    const response = await call(PATCH, "PATCH", { idpGroupIds: ["grp-other"] })
    expect(response.status).toBe(409)
    expect((changes[0] as RoleChange).idpGroupIds).toEqual(["grp-other"])
  })

  it("refuses deleting the last role that grants console_access", async () => {
    lastHolder = true
    const response = await call(DELETE, "DELETE")
    expect(response.status).toBe(409)
    expect(changes).toEqual([{ removedRole: ROLE_ID }])
  })
})
