import { beforeEach, describe, expect, it, mock } from "bun:test"
import z from "zod"
import { ManagedConfigV2 } from "@vindcom/platform-core/config/managed-config-v2"
import { createFakeDb, HOME_TENANT_ID } from "#lib/server/route-access.test-fixture.ts"

const HOME_USER_ID = "b1000000-0000-4000-8000-0000000000c3"
const PROXY_PASSWORD = "proxy-pass-route-5e1"
const PLUGIN_SECRET = "plugin-secret-route-a77"
const FIXTURE = new URL("../../../../../../../engine-config-rs/fixtures/managed-config.v2.json", import.meta.url)
const SIGNING_KEY = { kid: "k1_AAAAAAAAAAAAAAAA", publicKey: "B".repeat(43) }
const AGENT_ETAG = `"agent-etag-1234"`

async function fullConfig(): Promise<ManagedConfigV2.Body> {
  const raw = z.record(z.string(), z.unknown()).parse(JSON.parse(await Bun.file(FIXTURE).text()))
  const parsed = ManagedConfigV2.parse(raw)
  if (!parsed.success) throw new Error("fixture must parse")
  return {
    ...parsed.data,
    networkProxy: {
      url: "http://proxy.corp.example:8080",
      bypass: [],
      credentials: { username: "proxy-user", password: PROXY_PASSWORD },
    },
    declarativePlugins: parsed.data.declarativePlugins.map((plugin) => ({
      ...plugin,
      secrets: { token: PLUGIN_SECRET },
    })),
  }
}

const CONFIG = await fullConfig()

const tenantRow = {
  id: HOME_TENANT_ID,
  name: "Home",
  slug: HOME_TENANT_ID,
  entraDirectoryId: HOME_TENANT_ID,
  idpDirectoryId: HOME_TENANT_ID,
  enabled: true,
  configTtlHours: 72,
  consoleIdleTimeoutMinutes: 30,
  consoleAbsoluteTimeoutHours: 12,
  agentIdleTimeoutMinutes: 30,
  agentAbsoluteTimeoutHours: 12,
  defaultPersonaName: null,
  consoleAssistantPersonaName: null,
  disabledNativeAgents: [],
  createdAt: new Date("2026-11-01T00:00:00Z"),
  updatedAt: new Date("2026-11-02T00:00:00Z"),
}

const fake = createFakeDb({ tenant: [tenantRow], role: [], user: [] })
const caller: { clientId: string | undefined; enterpriseWebuiClientId: string | null } = {
  clientId: undefined,
  enterpriseWebuiClientId: null,
}
const signed: string[] = []

mock.module("#db", () => ({ db: fake.db }))
mock.module("#lib/server/enrollment/definitive-refusal.ts", () => ({
  requireAgentAuth: async () => ({
    tenantId: HOME_TENANT_ID,
    userId: "subject-home",
    subjectSpace: "idp",
    email: "member@corp.example",
    roles: [],
    clientId: caller.clientId,
    session: null,
  }),
}))
mock.module("#lib/server/enrollment/request-gate.ts", () => ({
  enrollmentGate: async () => ({ kind: "continue", responseHeaders: {} }),
}))
mock.module("#lib/server/identity-provider-store.ts", () => ({
  IdentityProviderStore: { webuiClientId: () => caller.enterpriseWebuiClientId },
}))
mock.module("#lib/server/agent-session-assurance.ts", () => ({
  AgentSessionAssurance: {
    LOCAL_ISSUER: "local",
    issuerOf: () => null,
    observe: () => "unknown",
    context: () => ({}),
    recordObservation: async () => {},
    readForAgents: async () => "unknown",
  },
}))
mock.module("#lib/server/license-features.ts", () => ({
  getEffectiveLicenseContext: async () => ({ licensed: true, features: {}, featureAccess: {} }),
  hasLicenseFeature: () => false,
}))
mock.module("#lib/server/subject-role-resolution.ts", () => ({ matchRolesForTenantSubject: async () => [] }))
mock.module("#lib/server/agent-caller.ts", () => ({
  findAgentCallerUser: async () => undefined,
  provisionAgentCaller: async (tenantId: string) => ({
    id: HOME_USER_ID,
    tenantId,
    idpUserId: "subject-home",
    entraObjectId: "subject-home",
    email: "member@corp.example",
    displayName: "Member",
    enabled: true,
  }),
}))
mock.module("#lib/server/interactive-sign-in.ts", () => ({
  bearerOf: () => "",
  guestFromToken: () => false,
  recordInteractiveSignIn: async () => {},
}))
mock.module("#lib/server/agents-md/resolve.ts", () => ({ resolveEffectiveAgentsMd: async () => null }))
mock.module("#lib/server/config-signing-keys.ts", () => ({
  loadActivePublicKey: async () => SIGNING_KEY,
  signAgentConfigResponse: async (input: { rawBody: string }) => {
    signed.push(input.rawBody)
    return `signed-${signed.length}`
  },
}))

import * as actualBuilder from "#lib/server/agent-config/managed-config-builder.ts"
mock.module("#lib/server/agent-config/managed-config-builder.ts", () => ({
  ...actualBuilder,
  buildManagedConfig: async () => ({ body: CONFIG, etag: AGENT_ETAG }),
}))

const webuiLogging: { level: { level: "error" | "warn" | "info" | "debug" } | undefined } = { level: undefined }
mock.module("#lib/server/logging-settings.ts", () => ({ loadWebuiLogging: async () => webuiLogging.level }))

const bootstrap = await import("./+server")

function event(label: string | null) {
  const headers: Record<string, string> = { Authorization: "Bearer test" }
  const request = new Request("http://localhost/api/v1/device/bootstrap", {
    method: "POST",
    headers: label === null ? headers : { ...headers, "x-ellmgate-client": label },
  })
  return { request, url: new URL(request.url) } as never
}

async function call(clientId: string | undefined, label: string | null) {
  caller.clientId = clientId
  const response = await bootstrap.POST(event(label))
  return { response, text: await response.text() }
}

const ENGINE_ONLY = [
  "networkProxy",
  "trustedCaCertificates",
  "sandbox",
  "security",
  "advisor",
  "agentsMd",
  "sessionExports",
]

describe("device bootstrap audience", () => {
  beforeEach(() => {
    signed.length = 0
    caller.enterpriseWebuiClientId = null
    webuiLogging.level = undefined
  })

  it("omits logging for the WebUI until a log level is configured", async () => {
    const { text } = await call("ellmgate-webui", null)
    const config = z.record(z.string(), z.unknown()).parse(JSON.parse(text).config)
    expect(Object.hasOwn(config, "logging")).toBe(false)
  })

  it("serves the WebUI only its resolved log level inside the signed body", async () => {
    webuiLogging.level = { level: "error" }
    const { text } = await call("ellmgate-webui", null)
    const parsed = ManagedConfigV2.parseBootstrap(JSON.parse(text))
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(parsed.data.config.logging).toEqual({ level: "error" })
    expect(signed).toEqual([text])
  })

  it("serves the WebUI client no credentials and no engine-only sections", async () => {
    const { response, text } = await call("ellmgate-webui", "webui/2026.11.0; api=1; rev=3")
    expect(response.status).toBe(200)
    expect(text).not.toContain(PROXY_PASSWORD)
    expect(text).not.toContain(PLUGIN_SECRET)
    expect(text).not.toContain('"password"')
    expect(text).not.toContain('"credentials"')
    expect(text).not.toContain("BEGIN CERTIFICATE")
    const body = z.record(z.string(), z.unknown()).parse(JSON.parse(text))
    const config = z.record(z.string(), z.unknown()).parse(body.config)
    for (const key of ENGINE_ONLY) expect(Object.hasOwn(config, key)).toBe(false)
    expect(ManagedConfigV2.parseBootstrap(JSON.parse(text)).success).toBe(true)
  })

  it("signs exactly the minimised WebUI body under its own ETag", async () => {
    const { response, text } = await call("ellmgate-webui", null)
    expect(signed).toEqual([text])
    expect(response.headers.get("x-ellmgate-config-signature")).toBe("signed-1")
    expect(response.headers.get("etag")).not.toBe(AGENT_ETAG)
    expect(response.headers.get("etag")).toMatch(/^"[0-9a-f]{16}"$/)
  })

  it("minimises for the configured Enterprise WebUI client id", async () => {
    caller.enterpriseWebuiClientId = "corp-webui"
    const { text } = await call("corp-webui", null)
    expect(text).not.toContain(PROXY_PASSWORD)
  })

  it("minimises when a native client id labels itself as the WebUI", async () => {
    const { text } = await call("ellmgate-tui", "webui/2026.11.0; api=1; rev=3")
    expect(text).not.toContain(PROXY_PASSWORD)
  })

  it("ignores a WebUI client claiming to be the engine", async () => {
    const { text } = await call("ellmgate-webui", "engine/2026.11.0; api=1; rev=3")
    expect(text).not.toContain(PROXY_PASSWORD)
  })

  for (const clientId of ["ellmgate-tui", "ellmgate-desktop", "ellmgate-vscode", "agent-app"]) {
    it(`serves ${clientId} the full config byte for byte`, async () => {
      const { response, text } = await call(clientId, "engine/2026.11.0; api=1; rev=3")
      const expected = JSON.stringify({
        tenant: {
          id: tenantRow.id,
          name: tenantRow.name,
          enabled: tenantRow.enabled,
          idpDirectoryId: tenantRow.idpDirectoryId,
          configTtlHours: tenantRow.configTtlHours,
          configSigningPublicKey: SIGNING_KEY,
          agentIdleTimeoutMinutes: tenantRow.agentIdleTimeoutMinutes,
          agentAbsoluteTimeoutHours: tenantRow.agentAbsoluteTimeoutHours,
          agentSessionAssurance: "unknown",
        },
        user: {
          id: HOME_USER_ID,
          entraObjectId: "subject-home",
          email: "member@corp.example",
          displayName: "Member",
          enabled: true,
          roles: [],
        },
        config: CONFIG,
      })
      expect(text).toBe(expected)
      expect(text).toContain(PROXY_PASSWORD)
      expect(response.headers.get("etag")).toBe(AGENT_ETAG)
      expect(response.headers.get("x-ellmgate-config-signature")).toBe("signed-1")
      expect(signed).toEqual([expected])
    })
  }
})
