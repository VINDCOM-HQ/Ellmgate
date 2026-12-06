import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test"
import { adminPrincipal, createAccessSimulator, principal, routeEvent } from "#lib/server/route-access.test-fixture.ts"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualAudit from "#lib/server/audit.ts"
import * as actualLicenseSync from "#lib/server/license-sync.ts"

const access = createAccessSimulator()
let activation: { activationServerUrl: string; tenantApiKey: string } | null = null

mock.module("#lib/server/auth.ts", () => ({ ...actualAuth, requireRole: access.requireRole }))
mock.module("#lib/server/audit.ts", () => ({ ...actualAudit, auditLog: async () => undefined }))
mock.module("#lib/server/license-sync.ts", () => ({
  ...actualLicenseSync,
  resolveTenantActivationAccess: async () => activation,
}))

const { GET } = await import("./+server")

const KEY = {
  kid: "dpl_1",
  publicKeyPem: "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----",
  status: "active",
}

const read = () => GET(routeEvent("http://localhost/api/v1/admin/settings/deployment-keys"))

let fetchSpy: ReturnType<typeof spyOn> | null = null

function upstream(response: Response) {
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async () => response) as unknown as typeof fetch)
}

beforeEach(() => {
  access.signIn(adminPrincipal())
  activation = { activationServerUrl: "https://activation.example", tenantApiKey: "key" }
})

afterEach(() => {
  fetchSpy?.mockRestore()
  fetchSpy = null
})

describe("GET /api/v1/admin/settings/deployment-keys", () => {
  it("answers 401 without a session and 403 to a non-admin", async () => {
    access.signOut()
    expect((await read()).status).toBe(401)
    access.signIn(principal())
    expect((await read()).status).toBe(403)
  })

  it("answers an empty data array before activation", async () => {
    activation = null
    const response = await read()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: [] })
  })

  it("answers the public keys as a data array", async () => {
    upstream(Response.json({ data: { keys: [KEY] } }))
    expect(await (await read()).json()).toEqual({ data: [KEY] })
  })

  it("answers 502 when the activation server fails instead of an empty 200", async () => {
    upstream(new Response("boom", { status: 500 }))
    const response = await read()
    expect(response.status).toBe(502)
    const body = (await response.json()) as { error: { code: string; message: string } }
    expect(body.error.code).toBe("activation_server_failed")
    expect(body.error.message).not.toContain("boom")
  })

  it("answers 502 to a reply that is not a key list", async () => {
    upstream(Response.json({ data: { keys: [{ kid: "dpl_1" }] } }))
    expect((await read()).status).toBe(502)
  })

  it("identifies the console and asks for JSON without following redirects", async () => {
    upstream(Response.json({ data: { keys: [KEY] } }))
    await read()
    const init = fetchSpy?.mock.calls[0]?.[1] as RequestInit
    const headers = new Headers(init.headers)
    expect(headers.get("user-agent")).toMatch(/^Ellmgate-Admin-Console\//)
    expect(headers.get("accept")).toBe("application/json")
    expect(headers.get("authorization")).toBe("Bearer key")
    expect(init.redirect).toBe("error")
  })

  it("answers 502 to a reply larger than the read cap", async () => {
    upstream(new Response(`{"data":{"keys":[]},"pad":"${"a".repeat(300_000)}"}`, { status: 200 }))
    expect((await read()).status).toBe(502)
  })
})
