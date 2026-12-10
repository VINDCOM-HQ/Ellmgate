import { beforeEach, describe, expect, it, mock } from "bun:test"
import { randomBytes } from "node:crypto"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import { License } from "@vindcom/platform-core/schemas/license"
import { CanarySettings } from "@vindcom/platform-core/schemas/canary-settings"
import type { SecurityPoliciesConsoleModule } from "@vindcom/platform-core/enterprise-contracts/security-policies"
import { ApiError } from "#lib/server/api-utils.ts"

import * as actualEnv from "#runtime-env"
mock.module("#runtime-env", () => ({ ...actualEnv, env: () => ({}) }))

const TENANT = "a0000000-0000-1000-8000-000000000001"
const ACTOR = "d0000000-0000-4000-8000-00000000000a"
const SECRET = `whsec_${randomBytes(24).toString("base64")}`

type AuthOutcome = "admin" | "viewer" | "unauthenticated" | "forbidden"

let authOutcome: AuthOutcome = "admin"
let features: License.Features = License.DEFAULT_FEATURES.enterprise
let stored: CanarySettings.Info = CanarySettings.DEFAULTS
const roleRequests: unknown[] = []
const calls: Array<{ fn: string; tenantId: string; arg?: unknown; actor?: string | null }> = []
const audits: Array<Record<string, unknown>> = []

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => ({ tenantId: TENANT, userId: "u" }),
  requireRole: async (_request: Request, roles: unknown) => {
    roleRequests.push(roles)
    if (authOutcome === "unauthenticated") throw new ApiError(401, "Unauthorized")
    if (authOutcome === "forbidden") throw new ApiError(403, "Forbidden")
    if (authOutcome === "viewer" && roles === "manage_security") throw new ApiError(403, "Forbidden")
    return { tenantId: TENANT, userId: "u", email: "admin@example.com", roles: [], session: null }
  },
}))
mock.module("#lib/server/department-auth.ts", () => ({
  getMergedPermissionFlags: async () =>
    authOutcome === "viewer"
      ? { console_access: true, view_configuration: true }
      : { console_access: true, manage_security: true },
}))
mock.module("#lib/server/actor-user.ts", () => ({ resolveActorUserId: async () => ACTOR }))
mock.module("#lib/server/license-features.ts", () => ({
  getEffectiveLicenseContext: async () => ({ features }),
  requireLicenseFeature: async (_tenantId: string, feature: License.FeatureFlagKey) => {
    if (!License.hasFeature(features, feature)) {
      throw new ApiError(403, "This feature requires an Enterprise license.", "license_required")
    }
    return { features }
  },
}))
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, _status: number, options?: Record<string, unknown>) => {
    audits.push(options ?? {})
  },
}))
const ELIGIBLE = "e0000000-0000-4000-8000-00000000000e"
const NOT_SECURITY = "e0000000-0000-4000-8000-00000000000f"
const FOREIGN_TENANT_USER = "f0000000-0000-4000-8000-000000000001"
let mailIsConfigured = true
let directoryScope: ReadonlySet<string> | null = null

mock.module("#lib/server/email/security-recipients.ts", () => ({
  loadSecurityRecipients: async (tenantId: string) =>
    tenantId === TENANT
      ? [
          { id: ELIGIBLE, displayName: "Security Admin", email: "security-admin@corp.example" },
          { id: ACTOR, displayName: "Admin", email: "admin@example.com" },
        ]
      : [],
}))
mock.module("#lib/server/email/mail-settings-store.ts", () => ({ mailConfigured: async () => mailIsConfigured }))
mock.module("#lib/server/user-directory-scope.ts", () => ({
  resolveUserDirectoryUserIds: async () => directoryScope,
  isVisibleInDirectory: (scope: ReadonlySet<string> | null, id: string) => scope === null || scope.has(id),
}))
mock.module("#lib/server/enterprise/hosts/canary-webhook-sealer.ts", () => ({
  createCanaryWebhookSealer: () => ({ seal: async () => "sealed", open: async () => SECRET }),
}))

const fakeModule: Pick<
  SecurityPoliciesConsoleModule,
  "canarySettings" | "updateCanarySettings" | "rotateCanaryWebhookSecret"
> = {
  canarySettings: async (tenantId) => {
    calls.push({ fn: "read", tenantId })
    return stored
  },
  updateCanarySettings: async (tenantId, update, actorUserId) => {
    calls.push({ fn: "update", tenantId, arg: update, actor: actorUserId })
    const after = CanarySettings.merge(stored, update)
    const problem = CanarySettings.problemOf(after)
    if (problem) throw new ApiError(400, CanarySettings.PROBLEM_MESSAGES[problem], problem)
    const change = { before: stored, after }
    stored = after
    return change
  },
  rotateCanaryWebhookSecret: async (tenantId, _sealer, actorUserId) => {
    calls.push({ fn: "rotate", tenantId, actor: actorUserId })
    stored = {
      ...stored,
      webhook: { ...stored.webhook, secretConfigured: true, secretRotatedAt: "2026-11-28T00:00:00.000Z" },
    }
    return { secret: SECRET, rotatedAt: "2026-11-28T00:00:00.000Z" }
  },
}

const actualLoader = await import("#lib/server/enterprise/loaders/security-policies.ts")
mock.module("#lib/server/enterprise/loaders/security-policies.ts", () => ({
  ...actualLoader,
  loadSecurityPolicies: async () => fakeModule,
}))

const settings = await import("./+server")
const secrets = await import("../webhook-secrets/+server")

const BASE = "http://localhost/api/v1/security-config/canary-tokens"

function read() {
  return settings.GET({ request: new Request(`${BASE}/settings`) } as never) as Promise<Response>
}

function patch(body: unknown) {
  return settings.PATCH({
    request: new Request(`${BASE}/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  } as never) as Promise<Response>
}

function rotateSecret() {
  return secrets.POST({
    request: new Request(`${BASE}/webhook-secrets`, { method: "POST" }),
  } as never) as Promise<Response>
}

describe("canary token settings API", () => {
  beforeEach(() => {
    authOutcome = "admin"
    features = License.DEFAULT_FEATURES.enterprise
    stored = CanarySettings.DEFAULTS
    roleRequests.length = 0
    calls.length = 0
    audits.length = 0
    mailIsConfigured = true
    directoryScope = null
  })

  it("answers 401 to an unauthenticated caller on every route and touches nothing", async () => {
    authOutcome = "unauthenticated"
    for (const response of [await read(), await patch({ rotationDays: 14 }), await rotateSecret()]) {
      expect(response.status).toBe(401)
    }
    expect(calls).toEqual([])
  })

  it("lets a viewer read the settings but not change them or the secret", async () => {
    authOutcome = "viewer"
    const response = await read()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect((await response.json()).data).toEqual(CanarySettings.view(CanarySettings.DEFAULTS, true))
    expect(roleRequests[0]).toEqual(["manage_security", "view_configuration"])
    expect((await patch({ rotationDays: 14 })).status).toBe(403)
    expect((await rotateSecret()).status).toBe(403)
    expect(calls).toEqual([{ fn: "read", tenantId: TENANT }])
  })

  it("shows a reader without manage_security how many recipients are chosen, never who they are", async () => {
    stored = { ...CanarySettings.DEFAULTS, email: { enabled: true, recipientUserIds: [ELIGIBLE, ACTOR] } }
    authOutcome = "viewer"
    const response = await read()
    expect(response.status).toBe(200)
    const body = await response.text()
    expect(JSON.parse(body).data.email).toEqual({ enabled: true, recipientUserIds: [], recipientCount: 2 })
    expect(body).not.toContain(ELIGIBLE)
    expect(body).not.toContain(ACTOR)
    authOutcome = "admin"
    expect((await (await read()).json()).data.email).toEqual({
      enabled: true,
      recipientUserIds: [ELIGIBLE, ACTOR],
      recipientCount: 2,
    })
  })

  it("answers 403 to a caller without a security role", async () => {
    authOutcome = "forbidden"
    expect((await read()).status).toBe(403)
    expect(calls).toEqual([])
  })

  it("answers the licence 403 without security policies", async () => {
    features = License.DEFAULT_FEATURES.community
    for (const response of [await read(), await patch({ rotationDays: 14 }), await rotateSecret()]) {
      expect(response.status).toBe(403)
      expect((await response.json()).error.code).toBe("license_required")
    }
    expect(calls).toEqual([])
  })

  it("changes the rotation interval and watch period for the caller's tenant and audits which settings changed", async () => {
    const response = await patch({ rotationDays: 14, watchDays: 90 })
    expect(response.status).toBe(200)
    expect((await response.json()).data).toMatchObject({ rotationDays: 14, watchDays: 90 })
    expect(calls).toEqual([{ fn: "update", tenantId: TENANT, arg: { rotationDays: 14, watchDays: 90 }, actor: ACTOR }])
    expect(audits).toEqual([
      expect.objectContaining({
        action: "canary_token.settings_update",
        resource: "canary_settings",
        forceLog: true,
        details: { change: { v: 1, fields: ["rotationDays", "watchDays"], masked: [] } },
      }),
    ])
  })

  it("audits the webhook change as masked fields, never its URL", async () => {
    await rotateSecret()
    audits.length = 0
    await patch({ webhook: { enabled: true, url: "https://hooks.example.com/c?token=abc" } })
    const change = (audits[0]?.details as { change: { fields: string[]; masked: string[] } }).change
    expect(change.fields).toEqual(["webhook"])
    expect(change.masked).toEqual(["webhook"])
    expect(JSON.stringify(audits)).not.toContain("hooks.example.com")
    expect(JSON.stringify(audits)).not.toContain("token=abc")
  })

  it("refuses out of range days, a watch shorter than the rotation, an http or credentialed URL and unknown fields", async () => {
    for (const body of [
      { rotationDays: 6 },
      { rotationDays: 366 },
      { watchDays: 29 },
      { watchDays: 1826 },
      { webhook: { url: "http://hooks.example.com/c" } },
      { webhook: { url: "https://user:pw@hooks.example.com/c" } },
      { webhook: { secret: SECRET } },
      { tenantId: "b0000000-0000-1000-8000-000000000002" },
      {},
    ]) {
      expect((await patch(body)).status).toBe(400)
    }
    const shorter = await patch({ rotationDays: 60, watchDays: 30 })
    expect(shorter.status).toBe(400)
    expect((await shorter.json()).error.code).toBe("watch_shorter_than_rotation")
    expect(audits).toEqual([])
  })

  it("refuses to switch the webhook on before a signing secret exists", async () => {
    const response = await patch({ webhook: { enabled: true, url: "https://hooks.example.com/c" } })
    expect(response.status).toBe(400)
    expect((await response.json()).error.code).toBe("webhook_secret_required")
  })

  it("shows a new signing secret once, never caches it and audits the rotation without it", async () => {
    const response = await rotateSecret()
    expect(response.status).toBe(201)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect((await response.json()).data).toEqual({ secret: SECRET, rotatedAt: "2026-11-28T00:00:00.000Z" })
    expect(calls).toEqual([{ fn: "rotate", tenantId: TENANT, actor: ACTOR }])
    expect(audits).toEqual([
      expect.objectContaining({
        action: "canary_token.webhook_secret_rotate",
        details: {
          rotatedAt: "2026-11-28T00:00:00.000Z",
          change: { v: 1, fields: ["webhookSecret"], masked: ["webhookSecret"] },
        },
      }),
    ])
    expect(JSON.stringify(audits)).not.toContain(SECRET)
    const after = await (await read()).json()
    expect(JSON.stringify(after)).not.toContain(SECRET)
    expect(after.data.webhook.secretConfigured).toBe(true)
  })

  it("puts every change behind the CSRF check", () => {
    expect(requiresCsrfCheck("/api/v1/security-config/canary-tokens/settings", "PATCH")).toBe(true)
    expect(requiresCsrfCheck("/api/v1/security-config/canary-tokens/webhook-secrets", "POST")).toBe(true)
    expect(requiresCsrfCheck("/api/v1/security-config/canary-tokens/settings", "GET")).toBe(false)
  })

  it("switches email alerts on for administrators who hold manage_security and audits the recipient fields masked", async () => {
    const response = await patch({ email: { enabled: true, recipientUserIds: [ELIGIBLE, ACTOR] } })
    expect(response.status).toBe(200)
    expect((await response.json()).data.email).toEqual({ enabled: true, recipientUserIds: [ELIGIBLE, ACTOR] })
    expect(audits[0]?.details).toMatchObject({
      change: {
        fields: ["email.enabled", "email.recipientUserIds"],
        masked: ["email.enabled", "email.recipientUserIds"],
      },
    })
    const text = JSON.stringify(audits)
    for (const value of [ELIGIBLE, ACTOR, "security-admin@corp.example", "admin@example.com"])
      expect(text).not.toContain(value)
  })

  it("refuses a recipient who does not hold manage_security, a foreign-tenant user and free-text addresses", async () => {
    for (const recipientUserIds of [[NOT_SECURITY], [FOREIGN_TENANT_USER], [ELIGIBLE, FOREIGN_TENANT_USER]]) {
      const response = await patch({ email: { enabled: true, recipientUserIds } })
      expect(response.status).toBe(400)
      expect((await response.json()).error.code).toBe("canary_email_recipient_refused")
    }
    expect((await patch({ email: { recipientUserIds: ["security-admin@corp.example"] } })).status).toBe(400)
    expect((await patch({ email: { addresses: ["security-admin@corp.example"] } })).status).toBe(400)
    expect(calls).toEqual([])
    expect(audits).toEqual([])
  })

  it("refuses a recipient outside the caller's user directory scope", async () => {
    directoryScope = new Set([ACTOR])
    const response = await patch({ email: { enabled: true, recipientUserIds: [ELIGIBLE] } })
    expect(response.status).toBe(400)
    expect((await response.json()).error.code).toBe("canary_email_recipient_refused")
    expect(calls).toEqual([])
  })

  it("refuses to switch email alerts on while outgoing mail is not configured", async () => {
    mailIsConfigured = false
    const response = await patch({ email: { enabled: true, recipientUserIds: [ELIGIBLE] } })
    expect(response.status).toBe(409)
    expect((await response.json()).error.code).toBe("mail_not_configured")
    expect(calls).toEqual([])
    expect((await patch({ email: { enabled: false } })).status).toBe(200)
  })

  it("refuses email switched on with nobody to tell", async () => {
    const response = await patch({ email: { enabled: true, recipientUserIds: [] } })
    expect(response.status).toBe(400)
    expect((await response.json()).error.code).toBe("email_recipients_required")
  })

  it("lets a viewer read the email recipient count but not change the recipients", async () => {
    authOutcome = "viewer"
    expect((await patch({ email: { enabled: false } })).status).toBe(403)
    const body = await (await read()).json()
    expect(body.data.email).toEqual({ enabled: false, recipientUserIds: [], recipientCount: 0 })
  })
})
