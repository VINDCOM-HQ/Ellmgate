import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"

const CONSOLE = "https://console.example.com"
const TENANT = "33333333-3333-4333-8333-333333333333"
const PRINCIPAL = "44444444-4444-4444-8444-444444444444"

const state = {
  provider: "google",
  verifyFails: false,
  clientId: "agent-app",
  idpSubject: "1048573629" as string | null,
}

function jwt(payload: Record<string, unknown>): string {
  const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")
  return `${b64({ alg: "RS256", typ: "at+jwt" })}.${b64(payload)}.sig`
}

import * as actualEnv from "#runtime-env"
mock.module("#runtime-env", () => ({ ...actualEnv, env: () => ({ ADMIN_CONSOLE_URL: CONSOLE }) }))
mock.module("#lib/server/local-issuer-tokens.ts", () => ({
  LocalTokens: {
    verifyAccessToken: async () => {
      if (state.verifyFails) throw new Error("bad signature")
      return { sub: PRINCIPAL, tid: TENANT, groups: [], email: "ada@example.com", clientId: state.clientId, cv: 3 }
    },
  },
}))
mock.module("#lib/server/identity-provider-store.ts", () => ({
  IdentityProviderStore: {
    current: () => ({
      enabled: true,
      provider: state.provider,
      adminClientId: "admin-app",
      agentClientIds: ["agent-app"],
      webuiClientId: "webui-app",
      additionalAudiences: [],
    }),
  },
}))
mock.module("#lib/server/principal-subject.ts", () => ({
  resolveIdpSubjectForPrincipal: async () => state.idpSubject,
}))

const { ExchangedBearer } = await import("./exchanged-bearer")

const exchanged = jwt({ iss: CONSOLE, sub: PRINCIPAL, iat: 1_700_000_000, auth_time: 1_699_999_000 })

describe("ExchangedBearer", () => {
  beforeEach(() => {
    state.provider = "google"
    state.verifyFails = false
    state.clientId = "agent-app"
    state.idpSubject = "1048573629"
  })

  it("recognises only tokens the console issued", () => {
    expect(ExchangedBearer.isConsoleToken(exchanged)).toBe(true)
    expect(ExchangedBearer.isConsoleToken(jwt({ iss: "https://accounts.google.com" }))).toBe(false)
    expect(ExchangedBearer.isConsoleToken("opaque")).toBe(false)
  })

  it("authenticates an exchanged token as the identity provider user it was issued for", async () => {
    expect(await ExchangedBearer.authenticate(exchanged)).toEqual({
      tenantId: TENANT,
      userId: "1048573629",
      subjectSpace: "idp",
      email: "ada@example.com",
      roles: [],
      clientId: "agent-app",
      session: null,
      bearerAuthTime: 1_699_999_000,
      bearerIssuedAt: 1_700_000_000,
      credentialVersion: 3,
    })
  })

  it("authenticates an exchanged token issued to the WebUI's own client", async () => {
    state.clientId = "webui-app"
    expect(await ExchangedBearer.authenticate(exchanged)).toMatchObject({ clientId: "webui-app", userId: "1048573629" })
  })

  it("refuses a bad signature, a console chat client, a provider without exchange and an unknown principal", async () => {
    state.verifyFails = true
    await expect(ExchangedBearer.authenticate(exchanged)).rejects.toMatchObject({ status: 401 })
    state.verifyFails = false
    state.clientId = "ellmgate-console-chat"
    await expect(ExchangedBearer.authenticate(exchanged)).rejects.toMatchObject({ status: 401 })
    state.clientId = "agent-app"
    state.provider = "entra"
    await expect(ExchangedBearer.authenticate(exchanged)).rejects.toMatchObject({ status: 401 })
    state.provider = "google"
    state.idpSubject = null
    await expect(ExchangedBearer.authenticate(exchanged)).rejects.toMatchObject({ status: 401 })
  })
})

afterAll(() => {
  mock.restore()
})
