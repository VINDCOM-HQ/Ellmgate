import { afterAll, afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test"
import { generateKeyPairSync } from "node:crypto"
import {
  activationFixtureData,
  activationFixtureResponse,
} from "#lib/server/activation-contract-fixtures/read-fixture.ts"

const TENANT = "11111111-2222-4333-8444-555555555555"
const FOREIGN_TENANT = "99999999-2222-4333-8444-555555555555"
const ACTIVATION_URL = "https://activation.example.com"
const LICENCE_KEY = "ELLM-COMMUNITY-SECRET-LICENCE-KEY"
const TENANT_API_KEY = "tak_live_secret_api_key"
const REGISTRATION_TOKEN = "f".repeat(64)

type AuditCall = { resource?: string; resourceId?: string; action?: string; details?: Record<string, unknown> }
type LicenceState = { tier: string; status: string; licensed: boolean; expiresAt: Date | null }
type RecordedCall = { path: string; headers: Headers; body: string }
type LogLine = { message: string; fields: Record<string, unknown> }

const audits: AuditCall[] = []
const licenceStates: LicenceState[] = []
const persisted: Record<string, unknown>[] = []
const calls: RecordedCall[] = []
const warnings: LogLine[] = []
const routes = new Map<string, () => Response>()
const state: {
  authorised: boolean
  cleared: number
  identityProviderSyncs: number
  announced: string[]
  tenantApiKeyEnc: string | null
} = {
  authorised: true,
  cleared: 0,
  identityProviderSyncs: 0,
  announced: [],
  tenantApiKeyEnc: null,
}
const auth = { tenantId: TENANT, userId: "idp-admin", email: "admin@corp.example", roles: ["admin"], session: null }

const unlicensed: LicenceState = { tier: "community", status: "unlicensed", licensed: false, expiresAt: null }
const active: LicenceState = { tier: "community", status: "active", licensed: true, expiresAt: null }

mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: () => ({ limit: async () => [{ name: "Corp", tenantApiKeyEnc: state.tenantApiKeyEnc }] }),
      }),
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: async () => {
          persisted.push(values)
        },
      }),
    }),
  }),
}))

import * as __actualEnv from "#runtime-env"
mock.module("#runtime-env", () => ({
  ...__actualEnv,
  env: () => ({ ADMIN_CONSOLE_URL: "https://console.corp.example" }),
}))

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => auth,
  requireRole: async () => auth,
  requireRoleForAction: async () =>
    state.authorised ? { auth } : { failure: { status: 403, data: { error: "Forbidden" } } },
}))

mock.module("#lib/server/tenant-credential-seal.ts", () => ({
  sealTenantCredential: async () => "sealed",
  openTenantCredential: async () => (state.tenantApiKeyEnc ? TENANT_API_KEY : null),
}))

mock.module("#lib/server/license-features.ts", () => ({
  getEffectiveLicenseContext: async () => licenceStates.shift() ?? active,
  hasLicenseFeature: () => false,
}))

mock.module("#lib/server/identity-provider-licence-sync.ts", () => ({
  syncIdentityProviderWithLicence: async () => {
    state.identityProviderSyncs += 1
  },
}))

mock.module("#lib/server/license-activation-state.ts", () => ({
  clearStoredLicenseState: async () => {
    state.cleared += 1
  },
}))

mock.module("#lib/server/license-change.ts", () => ({
  announceLicenseChange: async (tenantId: string) => {
    state.announced.push(tenantId)
  },
}))

mock.module("#lib/getting-started/compute-status.ts", () => ({
  resetGettingStartedAfterLicenseDeactivation: async () => undefined,
  syncGettingStartedAfterLicenseActivation: async () => undefined,
}))

mock.module("#lib/server/chat-utils.ts", () => ({ resolveUserId: async () => "99990000-0000-4000-8000-000000000009" }))

mock.module("#lib/server/activation-provision.ts", () => ({
  resolveTenantActivationApiKey: async () => ({ apiKey: TENANT_API_KEY }),
}))

mock.module("#lib/server/activation-registration.ts", () => ({
  getOrCreateActivationRegistrationToken: async () => REGISTRATION_TOKEN,
}))

mock.module("#lib/server/ellmgate-licence-documents.ts", () => ({
  ELLMGATE_SOFTWARE_LICENCE_MODEL: "fair-code",
  loadEllmgateLicenceDocuments: async () => [],
}))

mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, _status: number, options?: AuditCall) => {
    audits.push({ ...options })
  },
}))

mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    debug: () => undefined,
    info: () => undefined,
    error: () => undefined,
    warn: (message: string, fields: Record<string, unknown> = {}) => {
      warnings.push({ message, fields })
    },
  },
}))

const savedActivationUrl = process.env.ACTIVATION_SERVER_URL
process.env.ACTIVATION_SERVER_URL = ACTIVATION_URL

const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
  const path = new URL(String(input)).pathname
  calls.push({ path, headers: new Headers(init?.headers), body: typeof init?.body === "string" ? init.body : "" })
  const respond = routes.get(path)
  return respond ? respond() : Response.json({ error: "Not found" }, { status: 404 })
})

const { actions, load } = await import("./+page.server")

const event = (fields: Record<string, string> = {}, headers: Record<string, string> = {}) => {
  const body = new FormData()
  Object.entries(fields).forEach(([key, value]) => body.append(key, value))
  return { request: new Request("http://localhost/license", { method: "POST", body, headers }) } as never
}

function callTo(path: string): RecordedCall | undefined {
  return calls.find((call) => call.path === path)
}

function bodyOf(path: string): Record<string, string> {
  return JSON.parse(callTo(path)?.body ?? "{}")
}

function activateResponse(overrides: Record<string, unknown>): () => Response {
  return () => Response.json({ data: { ...activationFixtureData("activate.json"), ...overrides } })
}

beforeEach(() => {
  audits.length = 0
  licenceStates.length = 0
  persisted.length = 0
  calls.length = 0
  warnings.length = 0
  routes.clear()
  state.authorised = true
  state.cleared = 0
  state.identityProviderSyncs = 0
  state.announced = []
  state.tenantApiKeyEnc = null
  routes.set("/api/v1/license/activate-community", () =>
    Response.json({ data: { ...activationFixtureData("activate-community.json"), tenantId: TENANT } }),
  )
  routes.set("/api/v1/license/activate", activateResponse({ tenantId: TENANT }))
  routes.set("/api/v1/license/deactivate", () => activationFixtureResponse("deactivate.json"))
})

afterEach(() => {
  fetchSpy.mockClear()
})

afterAll(() => {
  fetchSpy.mockRestore()
  if (savedActivationUrl === undefined) delete process.env.ACTIVATION_SERVER_URL
  else process.env.ACTIVATION_SERVER_URL = savedActivationUrl
  mock.restore()
})

describe("licence page identity provider re-evaluation", () => {
  it("re-evaluates the identity provider against the new licence after an activation", async () => {
    licenceStates.push(unlicensed)
    await actions.activateCommunity(event())
    expect(state.identityProviderSyncs).toBe(1)
  })
})

describe("licence page announces every licence change", () => {
  it("announces a Community activation", async () => {
    licenceStates.push(unlicensed)
    await actions.activateCommunity(event())
    expect(state.announced).toEqual([TENANT])
  })

  it("announces an Enterprise key activation", async () => {
    licenceStates.push(unlicensed)
    await actions.activate(event({ licenseKey: LICENCE_KEY }))
    expect(state.announced).toEqual([TENANT])
  })

  it("announces nothing when the activation is refused", async () => {
    routes.set("/api/v1/license/activate", activateResponse({ tenantId: FOREIGN_TENANT }))
    licenceStates.push(unlicensed)
    await actions.activate(event({ licenseKey: LICENCE_KEY }))
    expect(state.announced).toEqual([])
  })
})

describe("licence page action audit", () => {
  it("audits a Community activation by field name, masking the licence key and API key", async () => {
    licenceStates.push(unlicensed)
    await actions.activateCommunity(event())
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({
      resource: "license",
      resourceId: TENANT,
      action: "license.activate_community",
      details: {
        change: {
          v: 1,
          fields: expect.arrayContaining(["status", "licensed", "licenseKey", "tenantApiKey"]),
          masked: ["licenseKey", "tenantApiKey"],
        },
      },
    })
    expect(audits[0]?.details).not.toHaveProperty("before")
    expect(audits[0]?.details).not.toHaveProperty("after")
    const serialised = JSON.stringify(audits)
    expect(serialised).not.toContain(LICENCE_KEY)
    expect(serialised).not.toContain(TENANT_API_KEY)
    expect(serialised).not.toContain(REGISTRATION_TOKEN)
  })

  it("audits a deactivation with the changed fields", async () => {
    licenceStates.push(active, unlicensed)
    const result = await actions.deactivate(event())
    expect(result).toEqual({ success: true, deactivated: true })
    expect(state.cleared).toBe(1)
    expect(audits[0]).toMatchObject({
      resource: "license",
      resourceId: TENANT,
      action: "license.deactivate",
      details: {
        activationServerNotified: false,
        change: {
          v: 1,
          fields: ["status", "licensed", "licenseKey", "tenantApiKey"],
          masked: ["licenseKey", "tenantApiKey"],
        },
      },
    })
    expect(callTo("/api/v1/license/deactivate")).toBeUndefined()
  })

  it("writes no audit when the caller is not an admin", async () => {
    state.authorised = false
    await actions.deactivate(event())
    await actions.activateCommunity(event())
    expect(audits).toEqual([])
    expect(state.cleared).toBe(0)
  })
})

describe("licence deactivation reports the real activation server outcome", () => {
  it("sends Bearer plus {reason} and records activationServerNotified true on 2xx", async () => {
    state.tenantApiKeyEnc = "sealed-api-key"
    licenceStates.push(active, unlicensed)
    await actions.deactivate(event())
    const call = callTo("/api/v1/license/deactivate")
    expect(call?.headers.get("authorization")).toBe(`Bearer ${TENANT_API_KEY}`)
    expect(bodyOf("/api/v1/license/deactivate")).toEqual({ reason: "Voluntary deactivation from admin console" })
    expect(audits[0]?.details).toMatchObject({ activationServerNotified: true })
    expect(warnings).toEqual([])
  })

  it("records activationServerNotified false and logs the status without secrets on a 400", async () => {
    state.tenantApiKeyEnc = "sealed-api-key"
    routes.set("/api/v1/license/deactivate", () => Response.json({ error: "Invalid request body" }, { status: 400 }))
    licenceStates.push(active, unlicensed)
    await actions.deactivate(event())
    expect(audits[0]?.details).toMatchObject({ activationServerNotified: false })
    expect(state.cleared).toBe(1)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]?.fields).toMatchObject({ tenantId: TENANT, status: 400 })
    expect(JSON.stringify(warnings)).not.toContain(TENANT_API_KEY)
  })
})

describe("licence key activation", () => {
  it("sends the licence key trimmed and stores it", async () => {
    licenceStates.push(unlicensed)
    const result = await actions.activate(event({ licenseKey: `  ${LICENCE_KEY}\n` }))
    expect(result).toEqual({ success: true, tier: "enterprise" })
    const call = callTo("/api/v1/license/activate")
    expect(call?.headers.get("authorization")).toBe(`Bearer ${TENANT_API_KEY}`)
    expect(bodyOf("/api/v1/license/activate")).toMatchObject({ licenseKey: LICENCE_KEY })
    expect(persisted).toHaveLength(1)
  })

  it("persists nothing when the activation server binds the licence to another tenant", async () => {
    routes.set("/api/v1/license/activate", activateResponse({ tenantId: FOREIGN_TENANT }))
    licenceStates.push(unlicensed)
    const result = await actions.activate(event({ licenseKey: LICENCE_KEY }))
    expect(result).toMatchObject({ status: 409 })
    expect(persisted).toEqual([])
    expect(audits).toEqual([])
    expect(state.identityProviderSyncs).toBe(0)
  })

  it("answers a refusal of the deployment's credentials as an upstream failure, never as the console's own 401", async () => {
    routes.set("/api/v1/license/activate", () => Response.json({ error: "Unauthorized at /srv" }, { status: 401 }))
    licenceStates.push(unlicensed)
    const result = await actions.activate(event({ licenseKey: LICENCE_KEY }))
    expect(result).toMatchObject({
      status: 502,
      data: { error: "The activation server did not accept this deployment's credentials." },
    })
    expect(JSON.stringify(result)).not.toContain("/srv")
    expect(persisted).toEqual([])
  })

  it("persists the activation server status (grace_period) instead of assuming active", async () => {
    routes.set("/api/v1/license/activate", activateResponse({ tenantId: TENANT, status: "grace_period" }))
    licenceStates.push(unlicensed)
    await actions.activate(event({ licenseKey: LICENCE_KEY }))
    expect(persisted[0]).toMatchObject({ licenseStatus: "grace_period", licenseTier: "enterprise" })
  })

  it("persists nothing when the activation response fails the contract (tier 'free')", async () => {
    routes.set("/api/v1/license/activate", activateResponse({ tenantId: TENANT, tier: "free" }))
    licenceStates.push(unlicensed)
    const result = await actions.activate(event({ licenseKey: LICENCE_KEY }))
    expect(result).toMatchObject({ status: 502 })
    expect(persisted).toEqual([])
  })

  it("sends adminConsoleVersion and falls back to ADMIN_CONSOLE_URL for an Origin of 'null'", async () => {
    licenceStates.push(unlicensed)
    await actions.activate(event({ licenseKey: LICENCE_KEY }, { origin: "null" }))
    expect(bodyOf("/api/v1/license/activate")).toMatchObject({
      adminConsoleUrl: "https://console.corp.example",
      adminConsoleVersion: expect.any(String),
    })
    await actions.activateCommunity(event({}, { origin: "null" }))
    expect(bodyOf("/api/v1/license/activate-community")).toMatchObject({
      adminConsoleUrl: "https://console.corp.example",
      adminConsoleVersion: expect.any(String),
    })
  })
})

describe("Enterprise licence request", () => {
  async function decryptEnvelope(privateKeyDer: Buffer, envelope: Record<string, string>): Promise<unknown> {
    const rsa = await crypto.subtle.importKey("pkcs8", privateKeyDer, { name: "RSA-OAEP", hash: "SHA-256" }, false, [
      "decrypt",
    ])
    const encryptedKey = Buffer.from(envelope.encryptedKey ?? "", "base64")
    const aesRaw = await crypto.subtle.decrypt({ name: "RSA-OAEP" }, rsa, encryptedKey)
    const aes = await crypto.subtle.importKey("raw", aesRaw, { name: "AES-GCM" }, false, ["decrypt"])
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: Buffer.from(envelope.iv ?? "", "base64"), tagLength: 128 },
      aes,
      Buffer.from(envelope.ciphertext ?? "", "base64"),
    )
    return JSON.parse(new TextDecoder().decode(plaintext))
  }

  it("audits the request without the notes text and sends adminConsoleVersion in the encrypted payload", async () => {
    const keys = generateKeyPairSync("rsa", { modulusLength: 2048 })
    const publicKey = keys.publicKey.export({ type: "spki", format: "der" }).toString("base64")
    const privateKeyDer = keys.privateKey.export({ type: "pkcs8", format: "der" })
    const requestId = "33333333-2222-4333-8444-555555555555"
    routes.set("/api/v1/license/request-encryption-key", () =>
      Response.json({ data: { keyId: "rek_contract", publicKey } }),
    )
    routes.set("/api/v1/license/request-enterprise", () => Response.json({ data: { requestId, status: "pending" } }))

    await actions.requestEnterprise(event({ notes: "Contact me on 0400 000 000" }))

    expect(audits[0]).toMatchObject({
      resource: "license",
      action: "license.request_enterprise",
      details: { requestId, notesProvided: true, change: { v: 1, fields: [], masked: [] } },
    })
    expect(JSON.stringify(audits)).not.toContain("0400")
    const payload = await decryptEnvelope(privateKeyDer, bodyOf("/api/v1/license/request-enterprise"))
    expect(payload).toMatchObject({ tenantId: TENANT, adminConsoleVersion: expect.any(String) })
  })
})

describe("licence page activation server URL refusals", () => {
  const savedNodeEnv = process.env.NODE_ENV

  afterEach(() => {
    process.env.ACTIVATION_SERVER_URL = ACTIVATION_URL
    if (savedNodeEnv === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = savedNodeEnv
  })

  it.each([
    ["an HTTP URL", "http://activation.example.com", "Activation server URL must use HTTPS"],
    ["a malformed URL", "not a url", "Invalid activation server URL"],
  ])("answers 400 with its own text for %s set as a development override", async (_label, url, text) => {
    process.env.NODE_ENV = "development"
    process.env.ACTIVATION_SERVER_URL = url
    const result = (await actions.activateCommunity(event())) as { status: number; data: { error: string } }
    expect(result.status).toBe(400)
    expect(result.data.error).toBe(text)
    expect(calls).toHaveLength(0)
  })
})

describe("licence page load", () => {
  const loadEvent = () =>
    ({ request: new Request("http://localhost/license"), url: new URL("http://localhost/license") }) as never

  async function licensedTo(): Promise<unknown> {
    const data = (await load(loadEvent())) as { license: { licensedTo: unknown } }
    return data.license.licensedTo
  }

  it("names the organisation a stored licence was issued to", async () => {
    licenceStates.push(active)
    expect(await licensedTo()).toBe("Corp")
  })

  it("names nobody while no licence is stored", async () => {
    licenceStates.push(unlicensed)
    expect(await licensedTo()).toBeNull()
  })
})
