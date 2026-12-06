import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { mockAuditSigningKey } from "#lib/server/audit-signing.test-support.ts"
import { randomUUID } from "node:crypto"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"

const available = await scratchPostgresAvailable()
if (!available)
  console.warn("[activation revocation scope postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

mockAuditSigningKey()
mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))

type Registration = typeof import("../agent-registration")
type Revocation = typeof import("./revocation-service")
type Store = typeof import("./activation-store")

let scratch: ScratchDatabase | undefined
let registration: Registration
let revocation: Revocation
let store: Store

const NOW = new Date()

function sql() {
  if (!scratch) throw new Error("scratch database missing")
  return scratch.sql
}

function b64(seed: string): string {
  return Buffer.from(seed.padEnd(32, "k").slice(0, 32)).toString("base64url")
}

async function insertTenant(): Promise<string> {
  const id = randomUUID()
  await sql()`
    INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
    VALUES (${id}, 'Revocation', ${`revocation-${id}`}, ${id}, ${id}, ${await testAuditSigningKeyEnc()})
  `
  return id
}

async function insertUser(tenantId: string): Promise<string> {
  const id = randomUUID()
  await sql()`
    INSERT INTO "user" ("id", "tenant_id", "entra_object_id", "idp_user_id", "email", "display_name")
    VALUES (${id}, ${tenantId}, ${id}, ${id}, ${`${id}@example.test`}, 'User')
  `
  return id
}

async function insertActivation(tenantId: string): Promise<string> {
  const token = randomUUID()
  await sql()`
    INSERT INTO "enrollment_token" (
      "id", "tenant_id", "token_class", "enrollment_key_enc", "label", "max_activations", "hourly_cap", "expires_at",
      "created_by"
    ) VALUES (${token}, ${tenantId}, 'bulk', 'ek2:test', 'pg-suite', 1000, 1000, ${new Date(Date.now() + 86_400_000)}, ${randomUUID()})
  `
  const id = randomUUID()
  await sql()`
    INSERT INTO "enrollment_activation" (
      "id", "tenant_id", "token_id", "status", "device_key_pub", "device_key_thumbprint", "platform"
    ) VALUES (${id}, ${tenantId}, ${token}, 'active', ${b64(`p-${id}`)}, ${b64(`t-${id}`)}, 'windows')
  `
  return id
}

async function heartbeat(tenantId: string, userId: string, activationId: string | null) {
  const outcome = await registration.upsertAgentRegistration({
    tenantId,
    userId,
    hostname: "shared-laptop",
    rawHostname: "shared-laptop",
    agentVersion: "1.0.0",
    agentType: "tui",
    clientId: null,
    sessionCount: 0,
    uptimeSeconds: 1,
    machineUpn: undefined,
    upnMismatch: false,
    now: NOW,
    activationId,
  })
  if (outcome.agentId && outcome.revokedAt === null && activationId) {
    await store.bindRegistrationToActivation({
      agentId: outcome.agentId,
      tenantId,
      activationId,
      userKeyId: null,
      now: NOW,
    })
  }
  return outcome
}

describe.skipIf(!available)("revoking one device activation (real Postgres)", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("activation_revocation"), () => true)
    await scratch.migrate()
    process.env.DATABASE_URL = scratch.url
    registration = await import("../agent-registration")
    revocation = await import("./revocation-service")
    store = await import("./activation-store")
  }, 180_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  test("revokes only that activation's registration and leaves the user's other enrolment on the host working", async () => {
    const tenant = await insertTenant()
    const user = await insertUser(tenant)
    const first = await insertActivation(tenant)
    const second = await insertActivation(tenant)
    const firstRow = await heartbeat(tenant, user, first)
    const secondRow = await heartbeat(tenant, user, second)
    expect(firstRow.agentId).not.toBe(secondRow.agentId)

    const result = await revocation.revokeActivations({
      tenantId: tenant,
      actorUserId: null,
      actorAuditId: "00000000-0000-0000-0000-000000000000",
      actorEmail: null,
      clientAddress: "127.0.0.1",
      scope: { kind: "ids", ids: [first] },
      now: NOW,
    })
    expect(result).toMatchObject({ revokedIds: [first], registrationsRevoked: 1 })

    const afterSecond = await heartbeat(tenant, user, second)
    expect(afterSecond).toMatchObject({ agentId: secondRow.agentId, revokedAt: null })
  })

  test("keeps the revoked device refused with its own enrolment, and when it drops its enrolment", async () => {
    const tenant = await insertTenant()
    const user = await insertUser(tenant)
    const first = await insertActivation(tenant)
    const second = await insertActivation(tenant)
    const firstRow = await heartbeat(tenant, user, first)
    await heartbeat(tenant, user, second)
    await revocation.revokeActivations({
      tenantId: tenant,
      actorUserId: null,
      actorAuditId: "00000000-0000-0000-0000-000000000000",
      actorEmail: null,
      clientAddress: "127.0.0.1",
      scope: { kind: "ids", ids: [first] },
      now: NOW,
    })
    expect((await heartbeat(tenant, user, first)).revokedAt).not.toBeNull()
    expect((await heartbeat(tenant, user, null)).revokedAt).not.toBeNull()
    const [row] = await sql()`SELECT revoked_at FROM agent_registration WHERE id = ${firstRow.agentId}`
    expect(row?.revoked_at).not.toBeNull()
  })
})
