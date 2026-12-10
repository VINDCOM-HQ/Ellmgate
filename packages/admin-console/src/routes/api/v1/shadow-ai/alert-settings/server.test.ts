import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

const ADMIN = "a1000000-0000-4000-8000-000000000001"
const OUTSIDER = "f1000000-0000-4000-8000-000000000009"

let authMode: "admin" | "viewer" | "anonymous" = "admin"
let licensed = true
let editionPresent = true
let mailReady = true
let stored = { email: { enabled: false, recipientUserIds: [] as string[] } }
const updates: Array<Record<string, unknown>> = []
const audits: Array<Record<string, unknown> | undefined> = []

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async (_request: unknown, role: unknown) => {
    if (authMode === "anonymous") throw new ApiError(401, "Unauthorized")
    if (authMode === "viewer" && role === "manage_security") throw new ApiError(403, "Insufficient permissions")
    return { tenantId: "tenant-1", userId: "subject-1" }
  },
}))
mock.module("#lib/server/actor-user.ts", () => ({ resolveActorUserId: async () => ADMIN }))
import * as actualAudit from "#lib/server/audit.ts"
mock.module("#lib/server/audit.ts", () => ({
  ...actualAudit,
  auditLog: async (_auth: unknown, _request: unknown, _status: number, options?: Record<string, unknown>) => {
    audits.push(options)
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
mock.module("#lib/server/email/mail-settings-store.ts", () => ({ mailConfigured: async () => mailReady }))
mock.module("#lib/server/enterprise/loaders/shadow-ai.ts", () => ({
  loadShadowAi: async () => {
    if (!editionPresent) throw new EnterpriseEditionRequired()
    return {
      alertSettings: async () => stored,
      updateAlertSettings: async (tenantId: string, update: { email: Record<string, unknown> }, actor: string) => {
        updates.push({ tenantId, update, actor })
        const before = stored
        stored = { email: { ...stored.email, ...update.email } as typeof stored.email }
        return { before, after: stored }
      },
    }
  },
}))

const { GET, PATCH } = await import("./+server")

function url(query = ""): URL {
  return new URL(`http://localhost/api/v1/shadow-ai/alert-settings${query}`)
}

function get(query = ""): Promise<Response> {
  return GET({ request: new Request(url(query)), url: url(query) } as never) as Promise<Response>
}

function patch(body: unknown, query = ""): Promise<Response> {
  const request = new Request(url(query), {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  return PATCH({ request, url: url(query) } as never) as Promise<Response>
}

describe("/api/v1/shadow-ai/alert-settings", () => {
  beforeEach(() => {
    authMode = "admin"
    licensed = true
    editionPresent = true
    mailReady = true
    stored = { email: { enabled: true, recipientUserIds: [ADMIN] } }
    updates.length = 0
    audits.length = 0
  })

  it("shows a security manager who is chosen and a reader only how many", async () => {
    expect((await (await get()).json()).data.email).toEqual({
      enabled: true,
      recipientUserIds: [ADMIN],
      recipientCount: 1,
    })
    authMode = "viewer"
    const response = await get()
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect((await response.json()).data.email).toEqual({ enabled: true, recipientUserIds: [], recipientCount: 1 })
  })

  it("saves the email choice for the caller's tenant and audits counts, not people", async () => {
    stored = { email: { enabled: false, recipientUserIds: [] } }
    const response = await patch({ email: { enabled: true, recipientUserIds: [ADMIN] } })
    expect(response.status).toBe(200)
    expect(updates).toEqual([
      { tenantId: "tenant-1", update: { email: { enabled: true, recipientUserIds: [ADMIN] } }, actor: ADMIN },
    ])
    expect(audits).toEqual([
      {
        action: "shadow_ai.alert_settings_update",
        resource: "shadow_ai_alert_settings",
        forceLog: true,
        details: {
          emailRecipientCount: 1,
          change: {
            v: 1,
            fields: ["email.enabled", "email.recipientUserIds"],
            masked: ["email.enabled", "email.recipientUserIds"],
          },
        },
      },
    ])
  })

  it("refuses a recipient who may not receive security email and email on without mail set up", async () => {
    const refused = await patch({ email: { recipientUserIds: [OUTSIDER] } })
    expect(refused.status).toBe(400)
    expect((await refused.json()).error.code).toBe("shadow_ai_alert_recipient_refused")
    mailReady = false
    const unconfigured = await patch({ email: { enabled: true } })
    expect(unconfigured.status).toBe(409)
    expect((await unconfigured.json()).error.code).toBe("mail_not_configured")
    expect(updates).toEqual([])
  })

  it("refuses unknown keys and query parameters", async () => {
    expect((await patch({ email: { enabled: true, webhook: "x" } })).status).toBe(400)
    expect((await patch({ email: { enabled: true } }, "?tenantId=x")).status).toBe(400)
    expect((await get("?tenantId=x")).status).toBe(400)
    expect(updates).toEqual([])
  })

  it("needs a security manager to change, a reader to view, the licence and the Enterprise edition", async () => {
    authMode = "anonymous"
    expect((await get()).status).toBe(401)
    authMode = "viewer"
    expect((await patch({ email: { enabled: false } })).status).toBe(403)
    authMode = "admin"
    licensed = false
    expect((await get()).status).toBe(403)
    licensed = true
    editionPresent = false
    expect((await patch({ email: { enabled: false } })).status).toBe(403)
    expect(updates).toEqual([])
  })
})
