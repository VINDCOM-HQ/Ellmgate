import { describe, it, expect, mock, beforeEach, afterAll } from "bun:test"
import { Encryption } from "@vindcom/platform-core/security/encryption"

const KEY = "a".repeat(64)
let rows: Array<Record<string, unknown>> = []
let selectedColumns: Record<string, unknown> | undefined
let hold: Promise<void> | null = null

import * as __actualEnv from "#runtime-env"
mock.module("#runtime-env", () => ({ ...__actualEnv, env: () => ({ ENCRYPTION_KEY: KEY }) }))

mock.module("#db", () => ({
  db: () => ({
    select: (columns?: Record<string, unknown>) => {
      selectedColumns = columns
      return {
        from: () => ({
          where: () => ({
            limit: async () => {
              const snapshot = rows
              const pending = hold
              if (pending) await pending
              return snapshot
            },
          }),
        }),
      }
    },
  }),
}))

mock.module("#schema", () => ({
  identityProviderTable: { singleton: "singleton" },
}))

let ssoLicensed = true
let licenceChecks = 0
let licenceReadError: Error | null = null
mock.module("#lib/server/identity-provider-licence.ts", () => ({
  IDENTITY_PROVIDER_FEATURE: "oidcSso",
  requireIdentityProviderLicence: async () => undefined,
  deploymentLicensesIdentityProvider: async () => {
    licenceChecks += 1
    return ssoLicensed
  },
  readIdentityProviderLicence: async () => {
    licenceChecks += 1
    if (licenceReadError) throw licenceReadError
    return ssoLicensed
  },
}))

const { IdentityProviderStore } = await import("./identity-provider-store")

function row(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    singleton: true,
    provider: "entra",
    adminClientId: "app-a",
    adminClientSecretEnc: null,
    agentClientIds: [],
    additionalAudiences: [],
    tenantDirectoryId: null,
    domain: null,
    discoveryUrl: null,
    scopes: null,
    claimUserId: null,
    claimEmail: null,
    claimGroups: null,
    enabled: true,
    ...overrides,
  }
}

describe("IdentityProviderStore", () => {
  beforeEach(() => {
    IdentityProviderStore.reset()
    rows = []
    ssoLicensed = true
  })

  it("reports not configured when no row exists", async () => {
    await IdentityProviderStore.refresh()
    expect(IdentityProviderStore.current()).toBeNull()
    expect(IdentityProviderStore.isConfigured()).toBe(false)
  })

  it("loads and decrypts the admin client secret", async () => {
    const enc = await Encryption.encrypt("super-secret", KEY)
    rows = [
      row({
        adminClientSecretEnc: enc,
        agentClientIds: ["app-b"],
        tenantDirectoryId: "tid-1",
        scopes: "openid profile",
      }),
    ]
    const cfg = await IdentityProviderStore.refresh()
    expect(cfg?.adminClientSecret).toBe("super-secret")
    expect(IdentityProviderStore.isConfigured()).toBe(true)
  })

  it("is not configured when the row is disabled", async () => {
    rows = [row({ enabled: false })]
    await IdentityProviderStore.refresh()
    expect(IdentityProviderStore.current()).not.toBeNull()
    expect(IdentityProviderStore.isConfigured()).toBe(false)
  })

  it("maps to the SSO_* env shape, joining audiences and omitting empties", async () => {
    rows = [row({ provider: "okta", agentClientIds: ["b1", "b2"], domain: "acme.okta.com" })]
    const cfg = await IdentityProviderStore.refresh()
    const sso = IdentityProviderStore.toSsoEnvVars(cfg!)
    expect(sso.SSO_PROVIDER).toBe("okta")
    expect(sso.SSO_CLIENT_ID).toBe("app-a")
    expect(sso.SSO_AGENT_CLIENT_IDS).toBe("b1,b2")
    expect(sso.SSO_DOMAIN).toBe("acme.okta.com")
    expect(sso.SSO_CLIENT_SECRET).toBeUndefined()
    expect(sso.SSO_ADDITIONAL_AUDIENCES).toBeUndefined()
  })

  it("signs the WebUI in with its own client and secret, never the console's", async () => {
    rows = [
      row({
        provider: "google",
        domain: "acme.com",
        adminClientSecretEnc: await Encryption.encrypt("console-secret", KEY),
        agentClientIds: ["agent-app"],
        webuiClientId: "webui-web",
        webuiClientSecretEnc: await Encryption.encrypt("webui-secret", KEY),
      }),
    ]
    const cfg = await IdentityProviderStore.refresh()
    expect(cfg?.webuiClientSecret).toBe("webui-secret")
    const webui = IdentityProviderStore.webuiSsoEnv()
    expect(webui).toMatchObject({
      SSO_PROVIDER: "google",
      SSO_CLIENT_ID: "webui-web",
      SSO_CLIENT_SECRET: "webui-secret",
      SSO_DOMAIN: "acme.com",
    })
    expect(JSON.stringify(webui)).not.toContain("console-secret")
  })

  it("has no WebUI sign-in without a distinct WebUI client or without the licence", async () => {
    rows = [row({ agentClientIds: ["agent-app"], webuiClientId: "agent-app" })]
    await IdentityProviderStore.refresh()
    expect(IdentityProviderStore.webuiSsoEnv()).toBeNull()
    rows = [row({ agentClientIds: ["agent-app"], webuiClientId: null })]
    await IdentityProviderStore.refresh()
    expect(IdentityProviderStore.webuiSsoEnv()).toBeNull()
    ssoLicensed = false
    rows = [row({ agentClientIds: ["agent-app"], webuiClientId: "webui-web" })]
    await IdentityProviderStore.refresh()
    expect(IdentityProviderStore.webuiSsoEnv()).toBeNull()
  })
})

afterAll(() => {
  mock.restore()
})

describe("IdentityProviderStore.readForGateway", () => {
  beforeEach(() => {
    IdentityProviderStore.reset()
    rows = []
    selectedColumns = undefined
    ssoLicensed = true
  })

  it("returns null when no identity provider is saved", async () => {
    expect(await IdentityProviderStore.readForGateway()).toBeNull()
  })

  it("never selects the encrypted admin client secret", async () => {
    rows = [row()]
    await IdentityProviderStore.readForGateway()
    expect(selectedColumns).toBeDefined()
    expect(Object.keys(selectedColumns ?? {})).not.toContain("adminClientSecretEnc")
  })

  it("defaults missing audience arrays to empty lists", async () => {
    rows = [row({ agentClientIds: null, additionalAudiences: null })]
    const result = await IdentityProviderStore.readForGateway()
    expect(result?.agentClientIds).toEqual([])
    expect(result?.additionalAudiences).toEqual([])
  })

  it("reads the database on every call instead of the process cache", async () => {
    rows = [row({ enabled: false })]
    await IdentityProviderStore.refresh()
    rows = [row({ enabled: true })]
    expect((await IdentityProviderStore.readForGateway())?.enabled).toBe(true)
    expect(IdentityProviderStore.isConfigured()).toBe(false)
  })
})

describe("IdentityProviderStore licence gate (oidcSso)", () => {
  beforeEach(() => {
    IdentityProviderStore.reset()
    rows = []
    ssoLicensed = true
    licenceChecks = 0
    licenceReadError = null
    hold = null
  })

  it("treats a saved, enabled identity provider as inactive when the deployment licence lacks oidcSso", async () => {
    ssoLicensed = false
    rows = [row({ enabled: true })]
    await IdentityProviderStore.refresh()
    expect(IdentityProviderStore.isLicensed()).toBe(false)
    expect(IdentityProviderStore.isConfigured()).toBe(false)
    expect(IdentityProviderStore.isSavedActive()).toBe(true)
    expect(IdentityProviderStore.ssoEnv().SSO_PROVIDER).toBeUndefined()
    expect(IdentityProviderStore.ssoEnv().SSO_CLIENT_ID).toBeUndefined()
  })

  it("activates the identity provider when the deployment licence includes oidcSso", async () => {
    rows = [row({ enabled: true })]
    await IdentityProviderStore.refresh()
    expect(IdentityProviderStore.isLicensed()).toBe(true)
    expect(IdentityProviderStore.isConfigured()).toBe(true)
    expect(IdentityProviderStore.ssoEnv().SSO_PROVIDER).toBe("entra")
  })

  it("falls back to inactive on the next refresh after the licence lapses", async () => {
    rows = [row({ enabled: true })]
    await IdentityProviderStore.refresh()
    expect(IdentityProviderStore.isConfigured()).toBe(true)
    ssoLicensed = false
    await IdentityProviderStore.refresh()
    expect(IdentityProviderStore.isConfigured()).toBe(false)
  })

  it("is unlicensed before the first refresh (fails closed)", () => {
    expect(IdentityProviderStore.isLicensed()).toBe(false)
    expect(IdentityProviderStore.isConfigured()).toBe(false)
  })

  it("checks the licence on every refresh", async () => {
    await IdentityProviderStore.refresh()
    await IdentityProviderStore.refresh()
    expect(licenceChecks).toBe(2)
  })

  it("publishes no identity provider to the gateway when unlicensed, even if the row is enabled", async () => {
    ssoLicensed = false
    rows = [row({ enabled: true })]
    expect(await IdentityProviderStore.readForGateway()).toBeNull()
  })

  it("re-reads the licence for every gateway read instead of trusting the process cache", async () => {
    rows = [row({ enabled: true })]
    await IdentityProviderStore.refresh()
    ssoLicensed = false
    expect(await IdentityProviderStore.readForGateway()).toBeNull()
    ssoLicensed = true
    expect((await IdentityProviderStore.readForGateway())?.provider).toBe("entra")
  })
})

describe("IdentityProviderStore refresh ordering", () => {
  beforeEach(() => {
    IdentityProviderStore.reset()
    rows = []
    ssoLicensed = true
    hold = null
  })

  async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  it("never lets an older, slower refresh resurrect an identity provider a newer refresh saw deleted", async () => {
    rows = [row({ enabled: true })]
    let release: () => void = () => undefined
    hold = new Promise<void>((resolve) => {
      release = resolve
    })
    const older = IdentityProviderStore.refresh()
    await settle()
    hold = null
    rows = []
    await IdentityProviderStore.refresh()
    expect(IdentityProviderStore.current()).toBeNull()
    release()
    await older
    expect(IdentityProviderStore.current()).toBeNull()
    expect(IdentityProviderStore.isConfigured()).toBe(false)
  })

  it("commits the licence and the row together from the same refresh", async () => {
    rows = [row({ enabled: true })]
    let release: () => void = () => undefined
    hold = new Promise<void>((resolve) => {
      release = resolve
    })
    const older = IdentityProviderStore.refresh()
    await settle()
    hold = null
    ssoLicensed = false
    await IdentityProviderStore.refresh()
    ssoLicensed = true
    release()
    await older
    expect(IdentityProviderStore.isLicensed()).toBe(false)
    expect(IdentityProviderStore.isConfigured()).toBe(false)
  })

  it("still drops the licence when the row read fails after the licence lapsed", async () => {
    rows = [row({ enabled: true })]
    await IdentityProviderStore.refresh()
    expect(IdentityProviderStore.isConfigured()).toBe(true)
    ssoLicensed = false
    hold = Promise.reject(new Error("database unavailable"))
    await expect(IdentityProviderStore.refresh()).rejects.toThrow("database unavailable")
    expect(IdentityProviderStore.isConfigured()).toBe(false)
  })
})

describe("IdentityProviderStore.readForGateway licence read failures", () => {
  beforeEach(() => {
    IdentityProviderStore.reset()
    rows = []
    ssoLicensed = true
    licenceReadError = null
    hold = null
  })

  it("throws when the licence cannot be read, so the gateway keeps its last good document", async () => {
    rows = [row({ enabled: true })]
    licenceReadError = new Error("database unavailable")
    await expect(IdentityProviderStore.readForGateway()).rejects.toThrow("database unavailable")
  })

  it("omits the identity provider only when the licence is confirmed missing", async () => {
    rows = [row({ enabled: true })]
    ssoLicensed = false
    expect(await IdentityProviderStore.readForGateway()).toBeNull()
  })
})

describe("IdentityProviderStore.isSaved", () => {
  beforeEach(() => {
    IdentityProviderStore.reset()
    rows = []
    hold = null
    ssoLicensed = false
  })

  it("reads the database for any saved row, enabled or not, regardless of licence or cache", async () => {
    expect(await IdentityProviderStore.isSaved()).toBe(false)
    rows = [row({ enabled: false })]
    expect(await IdentityProviderStore.isSaved()).toBe(true)
    expect(IdentityProviderStore.current()).toBeNull()
  })
})
