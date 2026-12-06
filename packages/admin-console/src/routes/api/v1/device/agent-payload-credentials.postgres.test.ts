import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomUUID } from "node:crypto"
import * as actualEnv from "#runtime-env"
import * as actualModelsDev from "#lib/server/models-dev.ts"
import * as actualLicenseFeatures from "#lib/server/license-features.ts"
import { modelsDevFixture } from "#lib/server/model-limits.test-fixture.ts"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"

const ENCRYPTION_KEY = "f".repeat(64)
const PROVIDER_KEY = "sk-live-provider-key-should-never-leave-0001"
const HEADER_SECRET = "header-secret-should-never-leave-0001"
const PLUGIN_SECRET = "plugin-secret-should-never-leave-0001"
const TENANT_ID = randomUUID()
const USER_ID = randomUUID()

const available = await scratchPostgresAvailable()
if (!available)
  console.warn("[agent payload credentials postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

const mode: { gatewayUrl: string | undefined } = { gatewayUrl: undefined }
const realModelsDev = { ...actualModelsDev }
const realLicenseFeatures = { ...actualLicenseFeatures }

mock.module("#runtime-env", () => ({
  ...actualEnv,
  env: () => ({
    ENCRYPTION_KEY,
    GATEWAY_URL: mode.gatewayUrl,
    ADMIN_CONSOLE_URL: "https://console.example.test",
  }),
}))
mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => ({
    tenantId: TENANT_ID,
    userId: USER_ID,
    subjectSpace: "console" as const,
    email: "agent-user@example.test",
    roles: [],
    session: null,
  }),
}))
mock.module("#lib/server/models-dev.ts", () => modelsDevFixture(realModelsDev))
mock.module("#lib/server/license-features.ts", () => ({
  ...realLicenseFeatures,
  getEffectiveLicenseContext: async (tenantId: string) => ({
    ...(await realLicenseFeatures.getEffectiveLicenseContext(tenantId)),
    licensed: true,
  }),
}))

let scratch: ScratchDatabase | undefined

async function seed(): Promise<void> {
  const { db } = await import("#db")
  const { tenantTable, userTable, llmConfigTable, declarativePluginTable } = await import("#schema")
  const { encryptTenantField } = await import("#lib/server/secret-fields.ts")
  await db()
    .insert(tenantTable)
    .values({
      id: TENANT_ID,
      name: "Agent Payload Credentials",
      slug: `agent-payload-credentials-${TENANT_ID}`,
      entraDirectoryId: TENANT_ID,
      idpDirectoryId: TENANT_ID,
      auditSigningKeyEnc: await testAuditSigningKeyEnc(),
    })
  await db().insert(userTable).values({
    id: USER_ID,
    tenantId: TENANT_ID,
    entraObjectId: USER_ID,
    idpUserId: USER_ID,
    email: "agent-user@example.test",
    displayName: "Agent User",
    authSource: "local",
    enabled: true,
  })
  await db()
    .insert(llmConfigTable)
    .values({
      tenantId: TENANT_ID,
      providerId: "openai",
      modelId: "gpt-payload-test",
      providerConfigEnc: await encryptTenantField(
        { apiKey: PROVIDER_KEY, extraHeaders: { "X-Secret": HEADER_SECRET }, region: "ap-southeast-2" },
        TENANT_ID,
        "llm_config.provider_config",
      ),
    })
  await db()
    .insert(declarativePluginTable)
    .values({
      tenantId: TENANT_ID,
      name: "payload-plugin",
      manifest: {
        apiVersion: "ellmgate.plugin/v1",
        name: "payload-plugin",
        description: "Payload plugin",
        tools: [{ name: "echo", description: "Echo input", transform: { output: "{{input.text}}" } }],
      },
      allowedHosts: ["api.example.test"],
      secretsEnc: await encryptTenantField({ token: PLUGIN_SECRET }, TENANT_ID, "declarative_plugin.secrets"),
    })
}

type AgentModel = Record<string, unknown>
type AgentPlugin = { secrets: Record<string, string>; allowedHosts: string[] }

async function fetchPayload(
  endpoint: "config" | "bootstrap",
): Promise<{ raw: string; config: Record<string, unknown> }> {
  const route = endpoint === "config" ? await import("./config/+server") : await import("./bootstrap/+server")
  const request = new Request(`https://console.example.test/api/v1/device/${endpoint}`, {
    method: endpoint === "bootstrap" ? "POST" : "GET",
    headers: { Authorization: "Bearer mocked" },
  })
  const handler = "POST" in route ? route.POST : route.GET
  const response = await handler({ request, url: new URL(request.url) } as never)
  expect(response.status).toBe(200)
  const raw = await response.text()
  const body = JSON.parse(raw) as Record<string, unknown>
  const config = (endpoint === "config" ? body : body.config) as Record<string, unknown>
  return { raw, config }
}

function assertCredentialFree(raw: string, config: Record<string, unknown>): void {
  expect(raw).not.toContain(PROVIDER_KEY)
  expect(raw).not.toContain(HEADER_SECRET)
  expect(raw).not.toContain(PLUGIN_SECRET)
  expect(raw).not.toContain("encryptedApiKey")
  const models = config.approvedModels as AgentModel[]
  expect(models.length).toBe(1)
  expect(Object.keys(models[0] ?? {})).not.toContain("providerConfig")
  expect(Object.keys(models[0] ?? {})).not.toContain("modelOptions")
  const plugins = config.declarativePlugins as AgentPlugin[]
  expect(plugins).toEqual([expect.objectContaining({ secrets: {}, allowedHosts: ["api.example.test"] })])
}

describe.skipIf(!available)(
  "agent config and bootstrap never carry provider keys or plugin secrets (real Postgres)",
  () => {
    beforeAll(async () => {
      scratch = await createScratchDatabase(scratchDatabaseName("agent_payload"), () => true)
      await scratch.migrate()
      process.env.DATABASE_URL = scratch.url
      await seed()
    }, 120_000)

    afterAll(async () => {
      await scratch?.drop()
    }, 60_000)

    for (const gatewayUrl of [undefined, "https://gateway.example.test"]) {
      const label = gatewayUrl ? "gateway configured" : "no gateway configured"
      for (const endpoint of ["config", "bootstrap"] as const) {
        test(`/agent/${endpoint} strips key material with ${label}`, async () => {
          mode.gatewayUrl = gatewayUrl
          const { raw, config } = await fetchPayload(endpoint)
          assertCredentialFree(raw, config)
        })
      }
    }

    test("bootstrap no longer carries credentialKey or hostnameKey and is Ed25519 signed", async () => {
      mode.gatewayUrl = undefined
      const { ConfigSignature } = await import("@vindcom/platform-core/security/config-signature")
      const route = await import("./bootstrap/+server")
      const nonce = ConfigSignature.newNonce()
      const request = new Request("https://console.example.test/api/v1/device/bootstrap", {
        method: "POST",
        headers: { Authorization: "Bearer mocked", [ConfigSignature.NONCE_HEADER]: nonce },
      })
      const response = await route.POST({ request, url: new URL(request.url) } as never)
      const raw = await response.text()
      const body = JSON.parse(raw) as {
        tenant: Record<string, unknown> & { configSigningPublicKey?: ConfigSignature.PublicKey }
        user: { id: string }
      }
      expect("credentialKey" in body.tenant).toBe(false)
      expect("hostnameKey" in body.tenant).toBe(false)
      expect(body.tenant.configSigningSecret).toBeUndefined()
      const firstUseKey = ConfigSignature.PublicKey.parse(body.tenant.configSigningPublicKey)
      const verified = await ConfigSignature.verify({
        header: response.headers.get(ConfigSignature.SIGNATURE_HEADER),
        rawBody: raw,
        typ: "bootstrap",
        anchor: null,
        firstUseKey,
        expectedNonce: nonce,
      })
      expect(verified.ok).toBe(true)
      if (!verified.ok) return
      expect(verified.envelope.tenantId).toBe(TENANT_ID)
      expect(verified.envelope.userId).toBe(body.user.id)

      const configRoute = await import("./config/+server")
      const configNonce = ConfigSignature.newNonce()
      const configRequest = new Request("https://console.example.test/api/v1/device/config", {
        headers: { Authorization: "Bearer mocked", [ConfigSignature.NONCE_HEADER]: configNonce },
      })
      const configResponse = await configRoute.GET({ request: configRequest, url: new URL(configRequest.url) } as never)
      const configRaw = await configResponse.text()
      const polled = await ConfigSignature.verify({
        header: configResponse.headers.get(ConfigSignature.SIGNATURE_HEADER),
        rawBody: configRaw,
        typ: "config",
        anchor: verified.anchor,
        expectedNonce: configNonce,
        expectedUserId: body.user.id,
      })
      expect(polled.ok).toBe(true)
      const replayedToOtherUser = await ConfigSignature.verify({
        header: configResponse.headers.get(ConfigSignature.SIGNATURE_HEADER),
        rawBody: configRaw,
        typ: "config",
        anchor: verified.anchor,
        expectedNonce: configNonce,
        expectedUserId: randomUUID(),
      })
      expect(replayedToOtherUser).toEqual({ ok: false, reason: "user-mismatch" })
    })
  },
)
