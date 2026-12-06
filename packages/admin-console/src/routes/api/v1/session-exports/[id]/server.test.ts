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

const { GET, PATCH, DELETE } = await import("./+server")

const url = (id: string) => `http://localhost/api/v1/session-exports/${id}`

const get = (id: string) => GET(sessionEvent(url(id), {}, { id }))
const patch = (id: string, options: Parameters<typeof sessionEvent>[1] = { body: {} }) =>
  PATCH(sessionEvent(url(id), { method: "PATCH", ...options }, { id }))
const remove = (id: string, csrf: boolean | string = true) =>
  DELETE(sessionEvent(url(id), { method: "DELETE", csrf }, { id }))

beforeEach(() => {
  resetSessionExportCalls()
  sessionExportAccess.signIn(PRINCIPALS.member)
})

describe("/api/v1/session-exports/[id]", () => {
  it("answers 401 to every method without a session", async () => {
    sessionExportAccess.signOut()
    expect((await get(HOME_EXPORT_ID)).status).toBe(401)
    expect((await patch(HOME_EXPORT_ID)).status).toBe(401)
    expect((await remove(HOME_EXPORT_ID)).status).toBe(401)
    expect(sessionExportCalls).toEqual([])
  })

  it("lets the owner read, update and delete the export", async () => {
    const read = await get(HOME_EXPORT_ID)
    expect(read.status).toBe(200)
    expect(read.headers.get("cache-control")).toBe("no-store")
    expect((await patch(HOME_EXPORT_ID)).status).toBe(200)
    const deleted = await remove(HOME_EXPORT_ID)
    expect(deleted.status).toBe(204)
    expect(await deleted.text()).toBe("")
  })

  it("answers 403 to PATCH and DELETE without the CSRF token, before the export is touched", async () => {
    expect(isCsrfGuarded(`/api/v1/session-exports/${HOME_EXPORT_ID}`, "PATCH")).toBe(true)
    expect(isCsrfGuarded(`/api/v1/session-exports/${HOME_EXPORT_ID}`, "DELETE")).toBe(true)
    expect((await patch(HOME_EXPORT_ID, { body: {}, csrf: false })).status).toBe(403)
    expect((await remove(HOME_EXPORT_ID, false)).status).toBe(403)
    expect((await remove(HOME_EXPORT_ID, "forged-token")).status).toBe(403)
    expect(sessionExportCalls).toEqual([])
  })

  it("answers 404 when another member of the tenant asks for the export", async () => {
    sessionExportAccess.signIn(PRINCIPALS.otherMember)
    expect((await get(HOME_EXPORT_ID)).status).toBe(404)
    expect((await patch(HOME_EXPORT_ID)).status).toBe(404)
    expect((await remove(HOME_EXPORT_ID)).status).toBe(404)
  })

  it("answers 404 for an export in a foreign tenant, even to an administrator", async () => {
    sessionExportAccess.signIn(PRINCIPALS.admin)
    expect((await get(FOREIGN_EXPORT_ID)).status).toBe(404)
    expect((await patch(FOREIGN_EXPORT_ID)).status).toBe(404)
    expect((await remove(FOREIGN_EXPORT_ID)).status).toBe(404)
    expect(sessionExportCalls.every((call) => call.tenantId === PRINCIPALS.admin.tenantId)).toBe(true)
  })

  it("answers 404 to an id that is not a UUID", async () => {
    for (const id of ["not-a-uuid", "../etc/passwd", "1"]) {
      expect((await get(id)).status).toBe(404)
      expect((await patch(id)).status).toBe(404)
      expect((await remove(id)).status).toBe(404)
    }
  })

  it("answers 415 to a PATCH that is not JSON and 400 to a malformed JSON body", async () => {
    expect((await patch(HOME_EXPORT_ID, { rawBody: "hold=true", contentType: "text/plain" })).status).toBe(415)
    expect((await patch(HOME_EXPORT_ID, { rawBody: "{not json" })).status).toBe(400)
    expect(sessionExportCalls).toEqual([])
  })
})
