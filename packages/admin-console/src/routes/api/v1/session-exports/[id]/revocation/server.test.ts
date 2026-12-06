import { beforeEach, describe, expect, it } from "bun:test"
import { PRINCIPALS, isCsrfGuarded, sessionEvent } from "#lib/server/session-route-access.test-fixture.ts"
import {
  FOREIGN_EXPORT_ID,
  HOME_EXPORT_ID,
  installSessionExportRouteMocks,
  resetSessionExportCalls,
  sessionExportAccess,
  sessionExportCalls,
} from "#lib/server/session-export/route-security.test-support.ts"

installSessionExportRouteMocks()

const { POST } = await import("./+server")

const revoke = (id: string, csrf: boolean | string = true) =>
  POST(sessionEvent(`http://localhost/api/v1/session-exports/${id}/revocation`, { method: "POST", csrf }, { id }))

beforeEach(() => {
  resetSessionExportCalls()
  sessionExportAccess.signIn(PRINCIPALS.member)
})

describe("POST /api/v1/session-exports/[id]/revocation", () => {
  it("answers 401 without a session", async () => {
    sessionExportAccess.signOut()
    expect((await revoke(HOME_EXPORT_ID)).status).toBe(401)
    expect(sessionExportCalls).toEqual([])
  })

  it("answers 403 without the CSRF token, before the export is touched", async () => {
    expect(isCsrfGuarded(`/api/v1/session-exports/${HOME_EXPORT_ID}/revocation`, "POST")).toBe(true)
    expect((await revoke(HOME_EXPORT_ID, false)).status).toBe(403)
    expect((await revoke(HOME_EXPORT_ID, "forged-token")).status).toBe(403)
    expect(sessionExportCalls).toEqual([])
  })

  it("revokes the owner's export", async () => {
    const response = await revoke(HOME_EXPORT_ID)
    expect(response.status).toBe(200)
    const body = (await response.json()) as { data: { revoked: boolean } }
    expect(body.data.revoked).toBe(true)
  })

  it("answers 404 to another member of the tenant", async () => {
    sessionExportAccess.signIn(PRINCIPALS.otherMember)
    expect((await revoke(HOME_EXPORT_ID)).status).toBe(404)
  })

  it("answers 404 for an export in a foreign tenant", async () => {
    sessionExportAccess.signIn(PRINCIPALS.admin)
    expect((await revoke(FOREIGN_EXPORT_ID)).status).toBe(404)
  })

  it("answers 404 to an id that is not a UUID", async () => {
    expect((await revoke("not-a-uuid")).status).toBe(404)
  })
})
