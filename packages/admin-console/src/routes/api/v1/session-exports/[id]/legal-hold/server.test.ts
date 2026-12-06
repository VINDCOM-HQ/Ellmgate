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

const hold = (id: string, options: Parameters<typeof sessionEvent>[1] = { body: { hold: true } }) =>
  POST(sessionEvent(`http://localhost/api/v1/session-exports/${id}/legal-hold`, { method: "POST", ...options }, { id }))

beforeEach(() => {
  resetSessionExportCalls()
  sessionExportAccess.signIn(PRINCIPALS.admin)
})

describe("POST /api/v1/session-exports/[id]/legal-hold", () => {
  it("answers 401 without a session", async () => {
    sessionExportAccess.signOut()
    expect((await hold(HOME_EXPORT_ID)).status).toBe(401)
    expect(sessionExportCalls).toEqual([])
  })

  it("answers 403 without the CSRF token, before the export is touched", async () => {
    expect(isCsrfGuarded(`/api/v1/session-exports/${HOME_EXPORT_ID}/legal-hold`, "POST")).toBe(true)
    expect((await hold(HOME_EXPORT_ID, { body: { hold: true }, csrf: false })).status).toBe(403)
    expect(sessionExportCalls).toEqual([])
  })

  it("sets a legal hold for an administrator", async () => {
    const response = await hold(HOME_EXPORT_ID)
    expect(response.status).toBe(200)
    const body = (await response.json()) as { data: { legalHold: boolean } }
    expect(body.data.legalHold).toBe(true)
  })

  it("answers 404 to a member who neither owns nor administers the export", async () => {
    sessionExportAccess.signIn(PRINCIPALS.otherMember)
    expect((await hold(HOME_EXPORT_ID)).status).toBe(404)
  })

  it("answers 404 for an export in a foreign tenant", async () => {
    expect((await hold(FOREIGN_EXPORT_ID)).status).toBe(404)
  })

  it("answers 404 to an id that is not a UUID", async () => {
    expect((await hold("not-a-uuid")).status).toBe(404)
  })

  it("refuses a non-JSON body with 415, malformed JSON with 400 and a non-boolean hold with 400", async () => {
    expect((await hold(HOME_EXPORT_ID, { rawBody: "hold=true", contentType: "text/plain" })).status).toBe(415)
    expect((await hold(HOME_EXPORT_ID, { rawBody: "{oops" })).status).toBe(400)
    expect((await hold(HOME_EXPORT_ID, { body: { hold: "yes" } })).status).toBe(400)
  })
})
