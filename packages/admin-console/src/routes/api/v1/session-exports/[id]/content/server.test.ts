import { beforeEach, describe, expect, it } from "bun:test"
import { PRINCIPALS, sessionEvent } from "#lib/server/session-route-access.test-fixture.ts"
import {
  FOREIGN_EXPORT_ID,
  HOME_EXPORT_ID,
  installSessionExportRouteMocks,
  resetSessionExportCalls,
  sessionExportAccess,
  sessionExportCalls,
} from "#lib/server/session-export/route-security.test-support.ts"

installSessionExportRouteMocks()

const { GET } = await import("./+server")

const read = (id: string) => GET(sessionEvent(`http://localhost/api/v1/session-exports/${id}/content`, {}, { id }))

beforeEach(() => {
  resetSessionExportCalls()
  sessionExportAccess.signIn(PRINCIPALS.member)
})

describe("GET /api/v1/session-exports/[id]/content", () => {
  it("answers 401 without a session", async () => {
    sessionExportAccess.signOut()
    expect((await read(HOME_EXPORT_ID)).status).toBe(401)
    expect(sessionExportCalls).toEqual([])
  })

  it("returns the owner's content with no-store", async () => {
    const response = await read(HOME_EXPORT_ID)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
  })

  it("answers 404 to another member of the tenant", async () => {
    sessionExportAccess.signIn(PRINCIPALS.otherMember)
    expect((await read(HOME_EXPORT_ID)).status).toBe(404)
  })

  it("answers 404 for an export in a foreign tenant", async () => {
    sessionExportAccess.signIn(PRINCIPALS.admin)
    expect((await read(FOREIGN_EXPORT_ID)).status).toBe(404)
  })

  it("answers 404 to an id that is not a UUID", async () => {
    expect((await read("not-a-uuid")).status).toBe(404)
  })
})
