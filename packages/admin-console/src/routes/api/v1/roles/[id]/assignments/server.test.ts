import { describe, it, expect, mock, beforeEach } from "bun:test"
import type { SQL } from "drizzle-orm"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  MEMBER_USER_ID,
  adminPrincipal,
  createAccessSimulator,
  principal,
  routeEvent,
  rowMatches,
} from "#lib/server/route-access.test-fixture.ts"

const ROLE_ID = "c1000000-0000-4000-8000-000000000001"
const FOREIGN_ROLE_ID = "c9000000-0000-4000-8000-000000000009"
const USER_A = "d1000000-0000-4000-8000-000000000001"

const access = createAccessSimulator()
const directoryScope: { current: ReadonlySet<string> | null } = { current: null }
const listed: string[] = []

const roleRows: Record<string, unknown>[] = [
  { id: ROLE_ID, tenantId: HOME_TENANT_ID, name: "Reviewers" },
  { id: FOREIGN_ROLE_ID, tenantId: FOREIGN_TENANT_ID, name: "Foreign" },
]

import * as __actualAuth from "#lib/server/auth.ts"
mock.module("#lib/server/auth.ts", () => ({
  ...__actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))

import * as __actualDepartmentAuth from "#lib/server/department-auth.ts"
mock.module("#lib/server/department-auth.ts", () => ({
  ...__actualDepartmentAuth,
  requireAnyPermission: access.requireAnyPermission,
}))

mock.module("#lib/server/user-directory-scope.ts", () => ({
  resolveUserDirectoryUserIds: async () => directoryScope.current,
  isVisibleInDirectory: (scope: ReadonlySet<string> | null, userId: string) => scope === null || scope.has(userId),
}))

import * as __actualAssignments from "#lib/server/role-subject-assignment-admin.ts"
mock.module("#lib/server/role-subject-assignment-admin.ts", () => ({
  ...__actualAssignments,
  listRoleAssignees: async (tenantId: string, roleId: string) => {
    listed.push(`${tenantId}:${roleId}`)
    return {
      users: [
        { id: USER_A, displayName: "Bea", email: "bea@corp.example" },
        { id: MEMBER_USER_ID, displayName: "Me", email: "me@corp.example" },
      ],
      unmatchedSubjectCount: 1,
    }
  },
}))

mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: (condition: SQL) => {
          const matches = roleRows.filter((row) => rowMatches(row, condition))
          return Object.assign(Promise.resolve(matches), { limit: () => Promise.resolve(matches) })
        },
      }),
    }),
  }),
}))

const route = await import("./+server")
const summaryRoute = await import("../assignment-summary/+server")

const event = (id: string, query = "") =>
  routeEvent(`http://localhost/api/v1/roles/${id}/assignments${query}`, {}, { id })
const summaryEvent = (id: string) => routeEvent(`http://localhost/api/v1/roles/${id}/assignment-summary`, {}, { id })

beforeEach(() => {
  access.signIn(adminPrincipal())
  directoryScope.current = null
  listed.length = 0
})

describe.each([
  ["GET /api/v1/roles/[id]/assignments", (id: string) => route.GET(event(id))],
  ["GET /api/v1/roles/[id]/assignment-summary", (id: string) => summaryRoute.GET(summaryEvent(id))],
])("%s access", (_name, call) => {
  it("returns 401 when unauthenticated", async () => {
    access.signOut()
    expect((await call(ROLE_ID)).status).toBe(401)
  })

  it("returns 403 for a member and for a policy manager without directory access", async () => {
    access.signIn(principal())
    expect((await call(ROLE_ID)).status).toBe(403)
    access.signIn(principal({ flags: { manage_policies: true } }))
    expect((await call(ROLE_ID)).status).toBe(403)
  })

  it("returns 400 for a non-UUID id", async () => {
    expect((await call("admin")).status).toBe(400)
  })

  it("returns 404 for a foreign-tenant role without listing it", async () => {
    expect((await call(FOREIGN_ROLE_ID)).status).toBe(404)
    expect(listed).toEqual([])
  })
})

describe("GET /api/v1/roles/[id]/assignments", () => {
  it("answers the assigned users as a page with no-store caching", async () => {
    const response = await route.GET(event(ROLE_ID))
    expect(response.status).toBe(200)
    expect(response.headers.get("Cache-Control")).toBe("no-store")
    const body = (await response.json()) as { data: Array<{ id: string }>; nextCursor: string | null }
    expect(Object.keys(body).sort()).toEqual(["data", "nextCursor"])
    expect(body.data.map((user) => user.id)).toEqual([USER_A, MEMBER_USER_ID])
    expect(body.nextCursor).toBeNull()
    expect(listed).toEqual([`${HOME_TENANT_ID}:${ROLE_ID}`])
  })

  it("pages by display name and follows the cursor", async () => {
    const first = (await (await route.GET(event(ROLE_ID, "?limit=1"))).json()) as {
      data: Array<{ id: string }>
      nextCursor: string
    }
    expect(first.data.map((user) => user.id)).toEqual([USER_A])
    const second = (await (await route.GET(event(ROLE_ID, `?limit=1&cursor=${first.nextCursor}`))).json()) as {
      data: Array<{ id: string }>
      nextCursor: string | null
    }
    expect(second.data.map((user) => user.id)).toEqual([MEMBER_USER_ID])
    expect(second.nextCursor).toBeNull()
  })

  it("refuses an unknown query parameter, an out-of-range limit and a foreign cursor", async () => {
    expect((await route.GET(event(ROLE_ID, "?users=all"))).status).toBe(400)
    expect((await route.GET(event(ROLE_ID, "?limit=501"))).status).toBe(400)
    expect((await route.GET(event(ROLE_ID, "?cursor=AAAAAAAAAAAAAAAA"))).status).toBe(400)
  })

  it("hides users outside a department-scoped viewer's directory", async () => {
    access.signIn(principal({ flags: { view_department_usage: true } }))
    directoryScope.current = new Set([MEMBER_USER_ID])
    const body = (await (await route.GET(event(ROLE_ID))).json()) as { data: Array<{ id: string }> }
    expect(body.data.map((user) => user.id)).toEqual([MEMBER_USER_ID])
  })
})

describe("GET /api/v1/roles/[id]/assignment-summary", () => {
  it("answers the visible, hidden and unmatched counts as one document", async () => {
    const response = await summaryRoute.GET(summaryEvent(ROLE_ID))
    expect(response.status).toBe(200)
    expect(response.headers.get("Cache-Control")).toBe("no-store")
    expect(await response.json()).toEqual({
      data: { visibleUserCount: 2, hiddenUserCount: 0, unmatchedSubjectCount: 1 },
    })
  })

  it("counts users hidden from a department-scoped viewer", async () => {
    access.signIn(principal({ flags: { view_department_usage: true } }))
    directoryScope.current = new Set([MEMBER_USER_ID])
    const body = (await (await summaryRoute.GET(summaryEvent(ROLE_ID))).json()) as {
      data: { visibleUserCount: number; hiddenUserCount: number }
    }
    expect(body.data).toMatchObject({ visibleUserCount: 1, hiddenUserCount: 1 })
  })
})
