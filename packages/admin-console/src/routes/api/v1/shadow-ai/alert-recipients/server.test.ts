import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const ADMIN = "a1000000-0000-4000-8000-000000000001"

let authMode: "admin" | "viewer" | "anonymous" = "admin"
let licensed = true

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async (_request: unknown, roles: unknown) => {
    if (authMode === "anonymous") throw new ApiError(401, "Unauthorized")
    expect(roles).toEqual(["manage_security", "view_configuration"])
    return { tenantId: "tenant-1", userId: "subject-1" }
  },
}))
mock.module("#lib/server/license-features.ts", () => ({
  requireLicenseFeature: async (_tenantId: string, feature: string) => {
    if (feature !== "shadowAi" || !licensed) throw new ApiError(403, "This feature requires an Enterprise license.")
  },
}))
import * as actualRecipients from "#lib/server/canary-email-recipients.ts"
mock.module("#lib/server/canary-email-recipients.ts", () => ({
  ...actualRecipients,
  canSeeCanaryRecipients: async () => authMode === "admin",
  visibleSecurityRecipients: async () => [{ id: ADMIN, displayName: "Admin", email: "admin@example.test" }],
}))
mock.module("#lib/server/email/mail-settings-store.ts", () => ({ mailConfigured: async () => true }))

const { GET } = await import("./+server")

function get(query = ""): Promise<Response> {
  const target = new URL(`http://localhost/api/v1/shadow-ai/alert-recipients${query}`)
  return GET({ request: new Request(target), url: target } as never) as Promise<Response>
}

describe("/api/v1/shadow-ai/alert-recipients", () => {
  beforeEach(() => {
    authMode = "admin"
    licensed = true
  })

  it("lists the security administrators to a security manager and only the count to a reader", async () => {
    const admin = await get()
    expect(admin.headers.get("cache-control")).toBe("no-store")
    expect((await admin.json()).data).toEqual({
      mailConfigured: true,
      candidateCount: 1,
      candidates: [{ id: ADMIN, displayName: "Admin", email: "admin@example.test" }],
    })
    authMode = "viewer"
    expect((await (await get()).json()).data).toEqual({ mailConfigured: true, candidateCount: 1, candidates: [] })
  })

  it("refuses query parameters, an anonymous caller and a missing licence", async () => {
    expect((await get("?tenantId=x")).status).toBe(400)
    authMode = "anonymous"
    expect((await get()).status).toBe(401)
    authMode = "admin"
    licensed = false
    expect((await get()).status).toBe(403)
  })
})
