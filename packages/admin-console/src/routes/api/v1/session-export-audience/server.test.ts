import { beforeEach, describe, expect, it, mock } from "bun:test"
import { FOREIGN_TENANT_ID, HOME_TENANT_ID, MEMBER_USER_ID } from "#lib/server/route-access.test-fixture.ts"
import { PRINCIPALS, sessionEvent } from "#lib/server/session-route-access.test-fixture.ts"
import {
  installSessionExportRouteMocks,
  sessionExportAccess,
} from "#lib/server/session-export/route-security.test-support.ts"
import * as actualGrants from "#lib/server/session-export/grants.ts"

const lookups: Array<{ tenantId: string; query: string; excludeUserId: string | null }> = []

installSessionExportRouteMocks()
mock.module("#lib/server/session-export/grants.ts", () => ({
  ...actualGrants,
  listAudienceCandidates: async (input: { tenantId: string; query: string; excludeUserId: string | null }) => {
    lookups.push({ tenantId: input.tenantId, query: input.query, excludeUserId: input.excludeUserId })
    return { users: [], roles: [], departments: [] }
  },
}))

const { GET } = await import("./+server")

const candidates = (search: string) => GET(sessionEvent(`http://localhost/api/v1/session-export-audience${search}`))

beforeEach(() => {
  lookups.length = 0
  sessionExportAccess.signIn(PRINCIPALS.member)
})

describe("GET /api/v1/session-export-audience", () => {
  it("answers 401 without a session", async () => {
    sessionExportAccess.signOut()
    expect((await candidates("?query=ann")).status).toBe(401)
    expect(lookups).toEqual([])
  })

  it("searches only the caller's tenant and leaves the caller out, ignoring a foreign tenant id", async () => {
    const response = await candidates(`?query=%20ann%20&tenantId=${FOREIGN_TENANT_ID}`)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(lookups).toEqual([{ tenantId: HOME_TENANT_ID, query: "ann", excludeUserId: MEMBER_USER_ID }])
  })

  it("refuses an over-long query or one with control characters with 400", async () => {
    expect((await candidates(`?query=${"a".repeat(101)}`)).status).toBe(400)
    expect((await candidates("?query=ann%00")).status).toBe(400)
    expect((await candidates("?query=ann%0Abob")).status).toBe(400)
    expect(lookups).toEqual([])
  })
})
