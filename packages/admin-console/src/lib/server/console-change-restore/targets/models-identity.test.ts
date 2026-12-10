import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { MailSettings } from "@vindcom/platform-core/schemas/mail-settings"
import type { NetworkProxy } from "@vindcom/platform-core/schemas/network-proxy"
import type { AuthContext } from "../../auth"
import * as actualAuth from "../../auth"
import * as actualTenantSettings from "../../tenant-settings-update"

const TENANT = "a1000000-0000-4000-8000-000000000001"
const FOREIGN = "f1000000-0000-4000-8000-00000000000f"
const MODEL = "b1000000-0000-4000-8000-00000000000b"

const AUTH: AuthContext = { tenantId: TENANT, userId: "u", email: "admin@example.com", roles: [], session: null }

const MAIL: MailSettings.Settings = {
  enabled: true,
  host: "smtp.example.com",
  port: 587,
  security: "starttls",
  username: "mailer",
  passwordConfigured: true,
  fromAddress: "console@example.com",
  replyTo: null,
  configured: true,
  updatedAt: "2026-12-09T00:00:00.000Z",
}

const PROXY: NetworkProxy.Settings = {
  enabled: true,
  url: "http://proxy.example.com:3128",
  bypass: ["internal.example.com"],
  credentialsConfigured: true,
  shareCredentialsWithTools: false,
  proxyResolvesNames: false,
  updatedAt: "2026-12-09T00:00:00.000Z",
}

const state = {
  permissions: new Set<string>(["manage_ai", "manage_platform"]),
  licensed: true,
  mailUpdates: [] as unknown[],
  proxyUpdates: [] as unknown[],
  loggingUpdates: [] as unknown[],
  tenantUpdates: [] as unknown[],
  storeRefusal: null as ApiError | null,
}

mock.module("../../auth", () => ({
  ...actualAuth,
  requireRole: async (_request: Request, permission: string) => {
    if (!state.permissions.has(permission)) throw new ApiError(403, "Forbidden", "forbidden")
    return AUTH
  },
  validateCsrf: () => undefined,
}))

mock.module("../../identity-provider-licence", () => ({
  requireIdentityProviderLicence: async () => {
    if (!state.licensed) throw new ApiError(403, "Licence required", "license_required")
  },
}))

mock.module("../../enrollment/admin-actor", () => ({
  resolveAdminActor: async () => ({ userUuid: null }),
}))

mock.module("../../email/mail-settings-store", () => ({
  loadMailSettings: async () => MAIL,
  saveMailSettings: async (_tenantId: string, update: MailSettings.Update) => {
    if (state.storeRefusal) throw state.storeRefusal
    state.mailUpdates.push(update)
    return { before: MAIL, after: { ...MAIL, ...update, password: undefined }, password: "kept" }
  },
}))

mock.module("../../network-proxy-settings", () => ({
  loadNetworkProxySettings: async () => PROXY,
  saveNetworkProxySettings: async (_tenantId: string, update: NetworkProxy.Update) => {
    if (state.storeRefusal) throw state.storeRefusal
    state.proxyUpdates.push(update)
    return { before: PROXY, after: PROXY, credentials: "kept" }
  },
}))

mock.module("../../logging-settings", () => ({
  loadLoggingSettings: async () => ({ level: null, components: {}, debugUntil: null, updatedAt: null }),
  saveLoggingSettings: async (_tenantId: string, update: unknown) => {
    state.loggingUpdates.push(update)
    return { before: {}, after: update }
  },
}))

mock.module("../../enrollment/gateway-pollers", () => ({
  readGatewayPollers: async () => null,
  allRecentPollersSupportLogging: () => true,
}))

mock.module("../../tenant-settings-update", () => ({
  ...actualTenantSettings,
  selectTenantSettings: async () => null,
  updateTenantSettings: async (_tenantId: string, body: unknown) => {
    if (state.storeRefusal) throw state.storeRefusal
    state.tenantUpdates.push(body)
    return { previous: {}, updated: body }
  },
}))

const { modelIdentityRestoreTargets } = await import("./models-identity")

function target(resource: string) {
  const found = modelIdentityRestoreTargets.find((entry) => entry.resource === resource)
  if (!found) throw new Error(`no restore target for ${resource}`)
  return found
}

function request(): Request {
  return new Request("http://localhost/api/v1/console-changes/c/restorations", { method: "POST" })
}

function restore(resource: string, values: Record<string, unknown>, resourceKey: string = TENANT) {
  return target(resource).apply({ actor: AUTH, request: request(), resourceKey, values, current: null })
}

async function refusal(promise: Promise<unknown>): Promise<{ status: number; code: string | undefined }> {
  try {
    await promise
    return { status: 0, code: undefined }
  } catch (error) {
    const failure = error as { status?: number; code?: string }
    return { status: failure.status ?? -1, code: failure.code }
  }
}

beforeEach(() => {
  state.permissions = new Set(["manage_ai", "manage_platform"])
  state.licensed = true
  state.mailUpdates = []
  state.proxyUpdates = []
  state.loggingUpdates = []
  state.tenantUpdates = []
  state.storeRefusal = null
})

describe("models and identity restore targets", () => {
  it("declares the secrets that are never restored and never recreates deleted objects", () => {
    expect(target("models").secretFields).toEqual(["providerConfig"])
    expect(target("identity-provider").secretFields).toEqual(["adminClientSecret", "webuiClientSecret"])
    expect(target("email_settings").secretFields).toEqual(["password"])
    expect(target("network_proxy").secretFields).toEqual(["credentials"])
    expect(modelIdentityRestoreTargets.every((entry) => entry.recreate === false)).toBe(true)
    expect(modelIdentityRestoreTargets.every((entry) => !entry.fields.some((field) => entry.secretFields.includes(field)))).toBe(
      true,
    )
  })

  it("restores mail server settings and keeps the password and personal values as they are", async () => {
    const applied = await restore("email_settings", { enabled: false, host: "mail.example.org", port: 465, security: "tls" })
    expect(state.mailUpdates).toEqual([
      {
        enabled: false,
        host: "mail.example.org",
        port: 465,
        security: "tls",
        username: "mailer",
        fromAddress: "console@example.com",
        replyTo: null,
      },
    ])
    expect(applied.before).toEqual(MAIL)
  })

  it("refuses recorded mail values the current schema rejects", async () => {
    expect(await refusal(restore("email_settings", { port: 70_000 }))).toEqual({ status: 409, code: "restore_invalid" })
    expect(state.mailUpdates).toEqual([])
  })

  it("turns a store refusal such as a password that must be entered again into restore_invalid", async () => {
    state.storeRefusal = new ApiError(400, MailSettings.PROBLEM_MESSAGES.mail_password_reenter, "mail_password_reenter")
    expect(await refusal(restore("email_settings", { host: "mail.example.org" }))).toEqual({
      status: 409,
      code: "restore_invalid",
    })
  })

  it("restores the proxy URL and bypass list without touching the stored credentials", async () => {
    await restore("network_proxy", { url: "http://proxy2.example.com:8080", bypass: [] })
    expect(state.proxyUpdates).toEqual([
      {
        enabled: true,
        url: "http://proxy2.example.com:8080",
        bypass: [],
        shareCredentialsWithTools: false,
        proxyResolvesNames: false,
      },
    ])
    expect(state.proxyUpdates.every((update) => !("credentials" in (update as object)))).toBe(true)
  })

  it("refuses a proxy restore whose kept credentials do not follow the URL", async () => {
    state.storeRefusal = new ApiError(400, "Enter the proxy credentials again", "proxy_credentials_required")
    expect(await refusal(restore("network_proxy", { url: "http://other.example.com:3128" }))).toEqual({
      status: 409,
      code: "restore_invalid",
    })
  })

  it("restores the log level and refuses a debug window that has already ended", async () => {
    await restore("logging", { level: "warn", components: {}, debugUntil: null })
    expect(state.loggingUpdates).toEqual([{ level: "warn", components: {} }])
    expect(
      await refusal(restore("logging", { level: "debug", components: {}, debugUntil: "2020-01-01T00:00:00.000Z" })),
    ).toEqual({ status: 409, code: "restore_invalid" })
  })

  it("restores tenant settings and turns the stored default agents back into an update", async () => {
    await restore("tenant", { configTtlHours: 12, defaultAgents: { tui: "build" } })
    expect(state.tenantUpdates).toEqual([
      { configTtlHours: 12, defaultAgents: { desktop: null, tui: "build", vscode: null, webui: null, bots: null } },
    ])
    expect(await refusal(restore("tenant", { configTtlHours: 0 }))).toEqual({ status: 409, code: "restore_invalid" })
  })

  it("refuses a deployment setting recorded under another deployment key", async () => {
    expect(await refusal(restore("tenant", { configTtlHours: 12 }, FOREIGN))).toEqual({
      status: 409,
      code: "restore_unsupported",
    })
    expect(await refusal(restore("email_settings", { port: 465 }, FOREIGN))).toEqual({
      status: 409,
      code: "restore_unsupported",
    })
    expect(state.tenantUpdates).toEqual([])
    expect(state.mailUpdates).toEqual([])
  })

  it("refuses a model provider the gateway no longer supports before reading anything", async () => {
    expect(await refusal(restore("models", { providerId: "not-a-provider" }, MODEL))).toEqual({
      status: 409,
      code: "restore_invalid",
    })
    expect(await refusal(restore("models", { modelId: "" }, MODEL))).toEqual({ status: 409, code: "restore_invalid" })
    expect(await refusal(restore("models", { enabled: true }, "not-a-model-id"))).toEqual({
      status: 409,
      code: "restore_unsupported",
    })
  })

  it.each([
    ["models", "manage_ai"],
    ["identity-provider", "manage_platform"],
    ["email_settings", "manage_platform"],
    ["network_proxy", "manage_platform"],
    ["logging", "manage_platform"],
    ["tenant", "manage_platform"],
  ])("authorizes %s with the edit route's %s permission", async (resource, permission) => {
    expect(await target(resource).authorize(request(), TENANT)).toEqual(AUTH)
    state.permissions.delete(permission)
    expect(await refusal(target(resource).authorize(request(), TENANT))).toEqual({ status: 403, code: "forbidden" })
  })

  it("needs the identity provider licence like the edit route", async () => {
    state.licensed = false
    expect(await refusal(target("identity-provider").authorize(request(), "singleton"))).toEqual({
      status: 403,
      code: "license_required",
    })
  })
})
