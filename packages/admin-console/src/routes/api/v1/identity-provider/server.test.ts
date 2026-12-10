import { describe, it, expect, mock, beforeEach, afterAll } from "bun:test"

const KEY = "a".repeat(64)
let storedRow: Record<string, unknown> | null = null
let refreshed = 0
let published = 0
let denyRole = false
let unauthenticated = false

import * as __actualEnv from "#runtime-env"
import { mockAuditSigningKey } from "#lib/server/audit-signing.test-support.ts"

mockAuditSigningKey()
mock.module("#runtime-env", () => ({ ...__actualEnv, env: () => ({ ENCRYPTION_KEY: KEY }) }))

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async () => {
    if (unauthenticated) {
      const { ApiError } = await import("#lib/server/api-utils.ts")
      throw new ApiError(401, "unauthenticated")
    }
    if (denyRole) {
      const { ApiError } = await import("#lib/server/api-utils.ts")
      throw new ApiError(403, "forbidden")
    }
    return { tenantId: "t", userId: "u" }
  },
}))
const audits: Array<Record<string, unknown> | undefined> = []
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: unknown, _status: number, options?: Record<string, unknown>) => {
    audits.push(options)
  },
}))
mock.module("#lib/server/identity-provider-store.ts", () => ({
  IdentityProviderStore: {
    refresh: async () => {
      refreshed += 1
    },
  },
}))
mock.module("#lib/server/config-publisher.ts", () => ({
  ConfigPublisher: {
    publishIdentityProviderChanged: async () => {
      published += 1
    },
  },
}))

mock.module("#db", () => ({
  db: () => ({
    select: () => ({ from: () => ({ where: () => ({ limit: async () => (storedRow ? [storedRow] : []) }) }) }),
    insert: () => ({
      values: (v: Record<string, unknown>) => ({
        onConflictDoUpdate: async () => {
          storedRow = { ...(storedRow ?? {}), ...v }
        },
      }),
    }),
    delete: () => ({
      where: async () => {
        storedRow = null
      },
    }),
  }),
}))

mock.module("#schema", () => ({ identityProviderTable: { singleton: "singleton" } }))

let ssoLicensed = true
mock.module("#lib/server/identity-provider-licence.ts", () => ({
  IDENTITY_PROVIDER_FEATURE: "oidcSso",
  deploymentLicensesIdentityProvider: async () => ssoLicensed,
  requireIdentityProviderLicence: async () => {
    if (!ssoLicensed) {
      const { ApiError } = await import("#lib/server/api-utils.ts")
      throw new ApiError(403, "This feature requires an Enterprise license.")
    }
  },
}))

let requirementOn = false
const stepUps: Array<string | undefined> = []
mock.module("#lib/server/enrollment/user-key-policy.ts", () => ({
  loadUserKeyPolicy: async () => ({
    requireEnrolledDeviceMode: requirementOn ? "enforce" : "off",
    userKeyCapDefault: 25,
    userKeyDormantDays: 90,
    attestationMaxAgeHours: 24,
  }),
}))
mock.module("#lib/server/enrollment/admin-actor.ts", () => ({
  resolveAdminActor: async () => ({ userUuid: "u", auditId: "u", email: null, authSource: "local", isOwner: true }),
}))
mock.module("#lib/server/enrollment/rate-limits.ts", () => ({ trustedClientAddress: () => "198.51.100.9" }))
mock.module("#lib/server/enrollment/owner-step-up.ts", () => ({
  requireOwnerStepUp: async (_auth: unknown, _actor: unknown, password: string | undefined) => {
    stepUps.push(password)
    if (password !== "right") {
      const { ApiError } = await import("#lib/server/api-utils.ts")
      throw new ApiError(400, "password required", "password_required")
    }
  },
}))

const { GET, PATCH, DELETE } = await import("./+server")

function put(body: Record<string, unknown>) {
  return PATCH({
    request: new Request("http://localhost/api/v1/identity-provider", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  } as never)
}
function get() {
  return GET({ request: new Request("http://localhost/api/v1/identity-provider") } as never)
}

const BASE = {
  provider: "entra",
  adminClientId: "app-a",
  agentClientIds: ["app-b"],
  tenantDirectoryId: "11111111-2222-4333-8444-555555555555",
  enabled: true,
}

describe("/api/v1/identity-provider", () => {
  beforeEach(() => {
    storedRow = null
    refreshed = 0
    published = 0
    denyRole = false
    unauthenticated = false
    audits.length = 0
    requirementOn = false
    stepUps.length = 0
    ssoLicensed = true
  })

  it("refuses to read or save the identity provider without the oidcSso licence", async () => {
    storedRow = { singleton: true, provider: "entra", adminClientId: "app-a", enabled: true }
    ssoLicensed = false
    const read = await get()
    expect(read.status).toBe(403)
    expect(await read.json()).toMatchObject({ error: { message: "This feature requires an Enterprise license." } })
    const saved = await put({ ...BASE, adminClientId: "app-z" })
    expect(saved.status).toBe(403)
    expect(storedRow?.adminClientId).toBe("app-a")
    expect(refreshed).toBe(0)
    expect(published).toBe(0)
  })

  it("lets an administrator remove a saved identity provider without the licence", async () => {
    storedRow = { singleton: true, provider: "entra", adminClientId: "app-a", enabled: true }
    ssoLicensed = false
    const res = await DELETE({
      request: new Request("http://x/api/v1/identity-provider", { method: "DELETE" }),
    } as never)
    expect(res.status).toBe(204)
    expect(await res.text()).toBe("")
    expect(storedRow).toBeNull()
    expect(refreshed).toBe(1)
    expect(published).toBe(1)
  })

  it("still requires an administrator to remove the identity provider", async () => {
    storedRow = { singleton: true, provider: "entra", adminClientId: "app-a", enabled: true }
    denyRole = true
    const res = await DELETE({
      request: new Request("http://x/api/v1/identity-provider", { method: "DELETE" }),
    } as never)
    expect(res.status).toBe(403)
    expect(storedRow).not.toBeNull()
  })

  it("needs the owner's step-up to change the WebUI client id while Require enrolled device is on", async () => {
    await put({ ...BASE, webuiClientId: "webui-spa" })
    requirementOn = true
    const refused = await put({ ...BASE, webuiClientId: "webui-other" })
    expect(refused.status).toBe(400)
    expect(storedRow?.webuiClientId).toBe("webui-spa")
    expect((await put({ ...BASE, webuiClientId: "webui-spa", adminClientId: "app-c" })).status).toBe(200)
    expect(stepUps).toEqual([undefined])
    const accepted = await put({ ...BASE, webuiClientId: "webui-other", password: "right" })
    expect(accepted.status).toBe(200)
    expect(storedRow?.webuiClientId).toBe("webui-other")
    expect(storedRow).not.toHaveProperty("password")
  })

  it("does not ask for step-up to change the WebUI client id while the requirement is off", async () => {
    expect((await put({ ...BASE, webuiClientId: "webui-spa" })).status).toBe(200)
    expect(stepUps).toEqual([])
  })

  it("stores a distinct WebUI client id, shows it and audits the change by field name", async () => {
    await put(BASE)
    audits.length = 0
    const res = await put({ ...BASE, webuiClientId: "webui-spa" })
    expect(res.status).toBe(200)
    expect((await res.json()).data.webuiClientId).toBe("webui-spa")
    expect(storedRow?.webuiClientId).toBe("webui-spa")
    const change = audits.find((options) => options?.action === "identity_provider_webui_client_change")
    expect(change).toEqual(
      expect.objectContaining({
        resource: "identity_provider",
        forceLog: true,
        details: { change: { v: 1, fields: ["webuiClientId"], masked: [] } },
      }),
    )
    expect(JSON.stringify(audits)).not.toContain("webui-spa")
    audits.length = 0
    await put({ ...BASE, webuiClientId: "webui-spa" })
    expect(audits.some((options) => options?.action === "identity_provider_webui_client_change")).toBe(false)
    await put(BASE)
    expect(storedRow?.webuiClientId).toBeNull()
  })

  it("refuses a WebUI client id shared with an agent client without saving", async () => {
    const res = await put({ ...BASE, webuiClientId: "app-b" })
    expect(res.status).toBe(400)
    expect(storedRow).toBeNull()
    expect(published).toBe(0)
  })

  it("encrypts the WebUI client secret, masks it and keeps it while the WebUI client id stays", async () => {
    const res = await put({ ...BASE, webuiClientId: "webui-spa", webuiClientSecret: "webui-shh" })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data.hasWebuiClientSecret).toBe(true)
    expect(JSON.stringify(body)).not.toContain("webui-shh")
    const enc = storedRow?.webuiClientSecretEnc
    expect(enc).toBeTruthy()
    expect(enc).not.toBe("webui-shh")
    await put({ ...BASE, webuiClientId: "webui-spa", adminClientId: "app-a2" })
    expect(storedRow?.webuiClientSecretEnc).toBe(enc)
    expect((await (await get()).json()).data.hasWebuiClientSecret).toBe(true)
  })

  it("drops the WebUI client secret with the client it belongs to", async () => {
    await put({ ...BASE, webuiClientId: "webui-spa", webuiClientSecret: "webui-shh" })
    await put({ ...BASE, webuiClientId: "webui-other" })
    expect(storedRow?.webuiClientSecretEnc).toBeNull()
    await put({ ...BASE, webuiClientId: "webui-other", webuiClientSecret: "other-shh" })
    await put(BASE)
    expect(storedRow?.webuiClientSecretEnc).toBeNull()
  })

  it("clears the WebUI client secret on an empty value", async () => {
    await put({ ...BASE, webuiClientId: "webui-spa", webuiClientSecret: "webui-shh" })
    await put({ ...BASE, webuiClientId: "webui-spa", webuiClientSecret: "" })
    expect(storedRow?.webuiClientSecretEnc).toBeNull()
  })

  it("refuses a WebUI client secret without a WebUI client id without saving", async () => {
    const res = await put({ ...BASE, webuiClientSecret: "webui-shh" })
    expect(res.status).toBe(400)
    expect(storedRow).toBeNull()
    expect(published).toBe(0)
  })

  it("refuses an unknown body field with 400 invalid_request without saving", async () => {
    const res = await put({ ...BASE, unexpectedField: true })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { error: { code: string } }
    expect(body.error.code).toBe("invalid_request")
    expect(storedRow).toBeNull()
    expect(published).toBe(0)
  })

  it("answers 401 to an unauthenticated caller for every method without touching the store", async () => {
    unauthenticated = true
    expect((await get()).status).toBe(401)
    expect((await put({ ...BASE, webuiClientId: "webui-spa", webuiClientSecret: "webui-shh" })).status).toBe(401)
    expect(
      (
        await DELETE({
          request: new Request("http://localhost/api/v1/identity-provider", { method: "DELETE" }),
        } as never)
      ).status,
    ).toBe(401)
    expect(storedRow).toBeNull()
  })

  it("returns null when nothing is configured", async () => {
    const res = await get()
    const body = await res.json()
    expect(body.data).toBeNull()
  })

  it("upserts, encrypts the secret, refreshes the store, and masks the response", async () => {
    const res = await put({ ...BASE, adminClientSecret: "shh" })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data.hasAdminClientSecret).toBe(true)
    expect(body.data.adminClientSecret).toBeUndefined()
    expect(JSON.stringify(body)).not.toContain("shh")
    expect(storedRow?.adminClientSecretEnc).toBeTruthy()
    expect(storedRow?.adminClientSecretEnc).not.toBe("shh")
    expect(refreshed).toBe(1)
    expect(published).toBe(1)
  })

  it("records the changed provider fields by name and masks a changed client secret", async () => {
    await put({ ...BASE, adminClientSecret: "shh" })
    audits.length = 0
    expect((await put({ ...BASE, adminClientId: "app-a2", adminClientSecret: "rotated" })).status).toBe(200)
    expect(audits).toHaveLength(1)
    expect(audits[0]).toEqual(
      expect.objectContaining({
        forceLog: true,
        details: { change: { v: 1, fields: ["adminClientId", "adminClientSecret"], masked: ["adminClientSecret"] } },
      }),
    )
    expect(JSON.stringify(audits)).not.toContain("rotated")
    expect(JSON.stringify(audits)).not.toContain("app-a2")
  })

  it("records the removed provider row by field name on delete", async () => {
    storedRow = {
      singleton: true,
      provider: "entra",
      adminClientId: "app-a",
      adminClientSecretEnc: "enc",
      enabled: true,
    }
    const res = await DELETE({
      request: new Request("http://localhost/api/v1/identity-provider", { method: "DELETE" }),
    } as never)
    expect(res.status).toBe(204)
    expect(audits[0]).toEqual(
      expect.objectContaining({
        details: {
          change: {
            v: 1,
            fields: ["singleton", "provider", "adminClientId", "adminClientSecret", "enabled"],
            masked: ["adminClientSecret"],
          },
        },
      }),
    )
  })

  it("preserves the existing secret when adminClientSecret is omitted", async () => {
    await put({ ...BASE, adminClientSecret: "shh" })
    const enc = storedRow?.adminClientSecretEnc
    await put({ ...BASE, adminClientId: "app-a2" })
    expect(storedRow?.adminClientSecretEnc).toBe(enc)
    expect(storedRow?.adminClientId).toBe("app-a2")
  })

  it("rejects an enabled configuration the gateway could not trust without saving or publishing", async () => {
    const res = await put({ ...BASE, tenantDirectoryId: "common", adminClientSecret: "super-secret-value" })
    expect(res.status).toBe(400)
    const text = await res.text()
    expect(text).toContain("tenantDirectoryId")
    expect(text).not.toContain("super-secret-value")
    expect(storedRow).toBeNull()
    expect(published).toBe(0)
    expect(refreshed).toBe(0)
  })

  it("rejects the admin console client id as an agent audience", async () => {
    const res = await put({ ...BASE, agentClientIds: ["app-a"] })
    expect(res.status).toBe(400)
    expect(storedRow).toBeNull()
  })

  it("saves an incomplete configuration while SSO is disabled", async () => {
    const res = await put({ provider: "okta", adminClientId: "app-a", enabled: false })
    expect(res.status).toBe(200)
    expect(published).toBe(1)
  })

  it("stores trimmed values", async () => {
    await put({ ...BASE, tenantDirectoryId: " 11111111-2222-4333-8444-555555555555 ", scopes: "  " })
    expect(storedRow?.tenantDirectoryId).toBe("11111111-2222-4333-8444-555555555555")
    expect(storedRow?.scopes).toBeNull()
  })

  it("refuses non-admins for every method without touching the store", async () => {
    denyRole = true
    expect((await put(BASE)).status).toBe(403)
    expect((await get()).status).toBe(403)
    const del = await DELETE({
      request: new Request("http://localhost/api/v1/identity-provider", { method: "DELETE" }),
    } as never)
    expect(del.status).toBe(403)
    expect(storedRow).toBeNull()
    expect(published).toBe(0)
  })

  it("deletes the config and refreshes", async () => {
    await put({ ...BASE, adminClientSecret: "shh" })
    refreshed = 0
    const res = await DELETE({
      request: new Request("http://localhost/api/v1/identity-provider", { method: "DELETE" }),
    } as never)
    expect(res.status).toBe(204)
    expect(await res.text()).toBe("")
    expect(storedRow).toBeNull()
    expect(refreshed).toBe(1)
  })
})

afterAll(() => {
  mock.restore()
})
