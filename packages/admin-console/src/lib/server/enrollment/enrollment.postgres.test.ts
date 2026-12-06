import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomUUID } from "node:crypto"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { enroll, type EnrollDeps, type EnrollmentSigner } from "./enroll-service"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"

const available = await scratchPostgresAvailable()
if (!available) console.warn("[enrollment postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))

type Repo = typeof import("./enrollment-repository")
type Revocation = typeof import("./revocation-service")
type Store = typeof import("./activation-store")
type Retention = typeof import("./retention")

let scratch: ScratchDatabase | undefined
let repo: Repo
let revocation: Revocation
let store: Store
let retention: Retention
let tenant = ""
let foreign = ""
let userId = ""
const NOW = new Date()

function key(seed: string): { pub: string; thumbprint: string } {
  const value = Buffer.from(seed.padEnd(32, "x").slice(0, 32)).toString("base64url")
  return { pub: value, thumbprint: Buffer.from(`t-${seed}`.padEnd(32, "y").slice(0, 32)).toString("base64url") }
}

async function sql() {
  if (!scratch) throw new Error("scratch database missing")
  return scratch.sql
}

async function insertTenant(label: string): Promise<string> {
  const id = randomUUID()
  await (await sql())`
    INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
    VALUES (${id}, ${label}, ${`${label}-${id}`}, ${id}, ${id}, ${await testAuditSigningKeyEnc()})
  `
  return id
}

async function insertToken(
  tenantId: string,
  tokenClass: "link" | "bulk",
  options: { max?: number; cap?: number | null } = {},
): Promise<string> {
  const id = randomUUID()
  const link = tokenClass === "link"
  await (await sql())`
    INSERT INTO "enrollment_token" (
      "id", "tenant_id", "token_class", "enrollment_key_enc", "label", "max_activations", "hourly_cap",
      "expires_at", "created_by", "created_at"
    ) VALUES (
      ${id}, ${tenantId}, ${tokenClass}, 'ek2:test', 'pg-suite', ${link ? 1 : (options.max ?? 10)},
      ${link ? null : (options.cap ?? 100)}, ${new Date(NOW.getTime() + (link ? 600_000 : 86_400_000))},
      ${randomUUID()}, ${NOW}
    )
  `
  return id
}

function activateInput(tenantId: string, tokenId: string, seed: string) {
  const device = key(seed)
  return {
    tokenId,
    tenantId,
    deviceKeyPub: device.pub,
    deviceKeyThumbprint: device.thumbprint,
    reported: { hostname: `host-${seed}`, platform: "linux" as const, arch: "x64" as const, agentVersion: null },
    clientAddress: "203.0.113.10",
    now: new Date(),
  }
}

async function tokenRow(id: string) {
  const [row] = await (await sql())`SELECT * FROM "enrollment_token" WHERE "id" = ${id}`
  return row!
}

async function auditCount(action: string, resourceId?: string): Promise<number> {
  const rows = resourceId
    ? await (await sql())`SELECT count(*)::int AS n FROM "audit_trail" WHERE "action" = ${action} AND "resource_id" = ${resourceId}`
    : await (await sql())`SELECT count(*)::int AS n FROM "audit_trail" WHERE "action" = ${action}`
  return Number(rows[0]?.n ?? 0)
}

describe.skipIf(!available)("enrolment persistence (real Postgres)", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("enrollment"), () => true)
    await scratch.migrate()
    process.env.DATABASE_URL = scratch.url
    repo = await import("./enrollment-repository")
    revocation = await import("./revocation-service")
    store = await import("./activation-store")
    retention = await import("./retention")
    tenant = await insertTenant("deployment")
    foreign = await insertTenant("foreign-control")
    userId = randomUUID()
    await (await sql())`
      INSERT INTO "user" ("id", "tenant_id", "entra_object_id", "idp_user_id", "email", "display_name")
      VALUES (${userId}, ${tenant}, 'oid', 'oid', 'owner@example.test', 'Owner')
    `
  }, 180_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  test("writes the activation, the counter and the audit record in one transaction", async () => {
    const tokenId = await insertToken(tenant, "bulk")
    const result = await repo.activateEnrollment(activateInput(tenant, tokenId, "a1"))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect((await tokenRow(tokenId)).activation_count).toBe(1)
    const [activation] = await (await sql())`SELECT * FROM "enrollment_activation" WHERE "id" = ${result.activationId}`
    expect(activation?.status).toBe("active")
    expect(activation?.hostname).toBe("host-a1")
    expect(activation?.ip_address).toBe("203.0.113.10")
    expect(await auditCount("enrollment_activate", result.activationId)).toBe(1)
  })

  test("a link token is single use", async () => {
    const tokenId = await insertToken(tenant, "link")
    expect((await repo.activateEnrollment(activateInput(tenant, tokenId, "l1"))).ok).toBe(true)
    expect(await repo.activateEnrollment(activateInput(tenant, tokenId, "l2"))).toEqual({
      ok: false,
      reason: "exhausted",
    })
    expect((await tokenRow(tokenId)).activation_count).toBe(1)
  })

  test.each([1, 2] as const)("a V%i response signing failure leaves a device token available for retry", async (v) => {
    const tokenId = await insertToken(tenant, "link")
    const consoleUrl = "https://console.example.test"
    const { pub: deviceKeyPub } = key(`signing-failure-v${v}`)
    const enrollmentKey = await EnrollmentProtocol.deriveEnrollmentKey(EnrollmentProtocol.generateSecret())
    const keypair = await ConfigSignature.generateKeyPair()
    const privateKey = await ConfigSignature.importPrivateKey(keypair.privateKeyPkcs8)
    const signer: EnrollmentSigner = {
      key: { kid: keypair.kid, publicKey: keypair.publicKey },
      chain: [],
      sign: (input) =>
        ConfigSignature.sign({
          privateKey,
          kid: keypair.kid,
          typ: "enrollment",
          tenantId: tenant,
          userId: input.enrollmentId,
          version: input.version,
          rawBody: input.rawBody,
          nonce: input.nonce,
          audience: input.audience,
          ttlSeconds: EnrollmentProtocol.RESPONSE_TTL_SECONDS,
        }),
    }
    const usedNonces = new Set<string>()
    const deps: EnrollDeps = {
      canonicalConsoleUrl: () => consoleUrl,
      now: () => new Date(),
      findToken: repo.findEnrollmentToken,
      openKey: async () => enrollmentKey,
      reserveNonce: async (nonce) => {
        if (usedNonces.has(nonce)) return false
        usedNonces.add(nonce)
        return true
      },
      makInUse: repo.makThumbprintInUse,
      activate: repo.activateEnrollment,
      loadSigner: async () => signer,
    }
    const request = async () => {
      const nonce = EnrollmentProtocol.newNonce()
      const proof = { nonce, consoleUrl, deviceKeyPub }
      return v === 1
        ? { ...proof, v, tokenId, clientProof: await EnrollmentProtocol.computeClientProof(enrollmentKey, proof) }
        : {
            ...proof,
            v,
            tokenId,
            clientProof: await UserKeyProtocol.computeClientProofV2(enrollmentKey, {
              ...proof,
              makThumbprint: null,
              makProtection: null,
            }),
          }
    }
    const brokenSigner: EnrollmentSigner = {
      ...signer,
      sign: async () => {
        throw new Error("signer unavailable")
      },
    }
    const context = { clientAddress: "203.0.113.10" }
    const auditBefore = await auditCount("enrollment_activate")
    const failure = await enroll({ ...deps, loadSigner: async () => brokenSigner }, await request(), context)
    const rows = await (await sql())`SELECT "id" FROM "enrollment_activation" WHERE "token_id" = ${tokenId}`
    expect({ failure, activations: rows.length, tokenCount: (await tokenRow(tokenId)).activation_count }).toMatchObject(
      {
        failure: { ok: false, reason: "signing_unavailable" },
        activations: 0,
        tokenCount: 0,
      },
    )
    expect(await auditCount("enrollment_activate")).toBe(auditBefore)
    const retried = await enroll(deps, await request(), context)
    expect(retried.ok).toBe(true)
    if (!retried.ok) return
    const signedId = JSON.parse(retried.rawBody).enrollmentId
    expect(signedId).toBe(retried.activationId)
    const saved = await (await sql())`SELECT "id" FROM "enrollment_activation" WHERE "token_id" = ${tokenId}`
    expect(saved.map((row) => row.id)).toEqual([signedId])
    expect(await auditCount("enrollment_activate", signedId)).toBe(1)
    expect((await tokenRow(tokenId)).activation_count).toBe(1)
  })

  test("a bulk token enforces its hourly cap", async () => {
    const tokenId = await insertToken(tenant, "bulk", { max: 10, cap: 2 })
    expect((await repo.activateEnrollment(activateInput(tenant, tokenId, "h1"))).ok).toBe(true)
    expect((await repo.activateEnrollment(activateInput(tenant, tokenId, "h2"))).ok).toBe(true)
    expect(await repo.activateEnrollment(activateInput(tenant, tokenId, "h3"))).toEqual({
      ok: false,
      reason: "hourly_cap",
    })
  })

  test("concurrent activations never exceed the activation limit", async () => {
    const tokenId = await insertToken(tenant, "bulk", { max: 3, cap: 100 })
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, index) => repo.activateEnrollment(activateInput(tenant, tokenId, `c${index}`))),
    )
    expect(results.filter((result) => result.ok).length).toBe(3)
    expect((await tokenRow(tokenId)).activation_count).toBe(3)
  })

  test("refuses a foreign-tenant negative control without writing anything", async () => {
    const tokenId = await insertToken(tenant, "bulk")
    expect(await repo.activateEnrollment(activateInput(foreign, tokenId, "f1"))).toEqual({
      ok: false,
      reason: "unknown_token",
    })
    expect((await tokenRow(tokenId)).activation_count).toBe(0)
  })

  test("refuses a device key that is already bound and leaves the counter untouched", async () => {
    const tokenId = await insertToken(tenant, "bulk")
    expect((await repo.activateEnrollment(activateInput(tenant, tokenId, "dup"))).ok).toBe(true)
    expect(await repo.activateEnrollment(activateInput(tenant, tokenId, "dup"))).toEqual({
      ok: false,
      reason: "duplicate_device_key",
    })
    expect((await tokenRow(tokenId)).activation_count).toBe(1)
  })

  test("raises the usage alert once when a bulk token reaches 80 percent", async () => {
    const tokenId = await insertToken(tenant, "bulk", { max: 5, cap: 100 })
    const outcomes = []
    for (const seed of ["u1", "u2", "u3", "u4", "u5"]) {
      outcomes.push(await repo.activateEnrollment(activateInput(tenant, tokenId, seed)))
    }
    expect(outcomes.map((outcome) => outcome.ok && outcome.usageAlert)).toEqual([false, false, false, true, false])
    expect((await tokenRow(tokenId)).usage_alerted_at).not.toBeNull()
    expect(await auditCount("enrollment_token_usage_alert", tokenId)).toBe(1)
  })

  test("revokes only this tenant's activations, revokes linked registrations and audits each one", async () => {
    const tokenId = await insertToken(tenant, "bulk")
    const foreignToken = await insertToken(foreign, "bulk")
    const mine = await repo.activateEnrollment(activateInput(tenant, tokenId, "r1"))
    const theirs = await repo.activateEnrollment(activateInput(foreign, foreignToken, "r2"))
    if (!mine.ok || !theirs.ok) throw new Error("setup failed")
    const registration = randomUUID()
    await (await sql())`
      INSERT INTO "agent_registration" ("id", "tenant_id", "user_id", "hostname", "agent_version", "device_id", "enrollment_activation_id")
      VALUES (${registration}, ${tenant}, ${userId}, 'host-r1', '1.0.0', ${randomUUID()}, ${mine.activationId})
    `

    const result = await revocation.revokeActivations({
      tenantId: tenant,
      actorUserId: userId,
      actorAuditId: userId,
      actorEmail: "owner@example.test",
      clientAddress: "198.51.100.4",
      scope: { kind: "ids", ids: [mine.activationId, theirs.activationId] },
      now: new Date(),
    })
    expect(result).toEqual({ revokedIds: [mine.activationId], registrationsRevoked: 1, userKeysRevoked: 0 })
    const [foreignRow] =
      await (await sql())`SELECT "status" FROM "enrollment_activation" WHERE "id" = ${theirs.activationId}`
    expect(foreignRow?.status).toBe("active")
    const [reg] =
      await (await sql())`SELECT "revoked_at", "revoked_by" FROM "agent_registration" WHERE "id" = ${registration}`
    expect(reg?.revoked_at).not.toBeNull()
    expect(reg?.revoked_by).toBe(userId)
    expect(await auditCount("enrollment_activation_revoke", mine.activationId)).toBe(1)
    expect(await auditCount("enrollment_activation_revoke", theirs.activationId)).toBe(0)

    const again = await revocation.revokeActivations({
      tenantId: tenant,
      actorUserId: userId,
      actorAuditId: userId,
      actorEmail: null,
      clientAddress: "198.51.100.4",
      scope: { kind: "ids", ids: [mine.activationId] },
      now: new Date(),
    })
    expect(again.revokedIds).toEqual([])
  })

  test("binds a registration only within the activation's tenant and records the heartbeat", async () => {
    const tokenId = await insertToken(tenant, "bulk")
    const activated = await repo.activateEnrollment(activateInput(tenant, tokenId, "b1"))
    if (!activated.ok) throw new Error("setup failed")
    const activation = await store.findDeviceActivation(activated.activationId)
    if (!activation?.deviceKeyPub || !activation.deviceKeyThumbprint) throw new Error("activation missing")
    const bound = {
      ...activation,
      deviceKeyPub: activation.deviceKeyPub,
      deviceKeyThumbprint: activation.deviceKeyThumbprint,
    }
    const foreignUser = randomUUID()
    await (await sql())`
      INSERT INTO "user" ("id", "tenant_id", "entra_object_id", "idp_user_id", "email", "display_name")
      VALUES (${foreignUser}, ${foreign}, 'f', 'f', 'f@example.test', 'F')
    `
    const own = randomUUID()
    const other = randomUUID()
    await (await sql())`
      INSERT INTO "agent_registration" ("id", "tenant_id", "user_id", "hostname", "agent_version")
      VALUES (${own}, ${tenant}, ${userId}, 'b1', '1.0.0'), (${other}, ${foreign}, ${foreignUser}, 'b1', '1.0.0')
    `
    const binding = { tenantId: bound.tenantId, activationId: bound.id, userKeyId: null, now: new Date() }
    await store.bindRegistrationToActivation({ agentId: own, ...binding })
    await store.bindRegistrationToActivation({ agentId: other, ...binding })
    const rows = await (await sql())`
      SELECT "id", "enrollment_activation_id" FROM "agent_registration" WHERE "id" IN (${own}, ${other})
    `
    const byId = Object.fromEntries(rows.map((row) => [String(row.id), row.enrollment_activation_id]))
    expect(byId[own]).toBe(activated.activationId)
    expect(byId[other]).toBeNull()
    const [heartbeat] =
      await (await sql())`SELECT "last_heartbeat_at" FROM "enrollment_activation" WHERE "id" = ${activated.activationId}`
    expect(heartbeat?.last_heartbeat_at).not.toBeNull()
  })

  test("unenrolment is audited once and never reopens a revoked activation", async () => {
    const tokenId = await insertToken(tenant, "bulk")
    const activated = await repo.activateEnrollment(activateInput(tenant, tokenId, "n1"))
    if (!activated.ok) throw new Error("setup failed")
    const found = await store.findDeviceActivation(activated.activationId)
    const bound = { ...found!, deviceKeyPub: found!.deviceKeyPub!, deviceKeyThumbprint: found!.deviceKeyThumbprint! }
    expect(await store.markUnenrolled({ activation: bound, clientAddress: "a", now: new Date() })).toBe("unenrolled")
    expect(await store.markUnenrolled({ activation: bound, clientAddress: "a", now: new Date() })).toBe("unenrolled")
    expect(await auditCount("enrollment_unenroll", activated.activationId)).toBe(1)

    const second = await repo.activateEnrollment(activateInput(tenant, tokenId, "n2"))
    if (!second.ok) throw new Error("setup failed")
    await revocation.revokeActivations({
      tenantId: tenant,
      actorUserId: null,
      actorAuditId: tenant,
      actorEmail: null,
      clientAddress: "a",
      scope: { kind: "ids", ids: [second.activationId] },
      now: new Date(),
    })
    const revoked = await store.findDeviceActivation(second.activationId)
    const revokedBound = {
      ...revoked!,
      deviceKeyPub: revoked!.deviceKeyPub!,
      deviceKeyThumbprint: revoked!.deviceKeyThumbprint!,
    }
    expect(await store.markUnenrolled({ activation: revokedBound, clientAddress: "a", now: new Date() })).toBe(
      "revoked",
    )
    expect((await store.findDeviceActivation(second.activationId))?.status).toBe("revoked")
  })

  test("retention clears old addresses, purges old closed activations and keeps audit records", async () => {
    const tokenId = await insertToken(tenant, "bulk")
    const old = await repo.activateEnrollment(activateInput(tenant, tokenId, "o1"))
    const closed = await repo.activateEnrollment(activateInput(tenant, tokenId, "o2"))
    if (!old.ok || !closed.ok) throw new Error("setup failed")
    const longAgo = new Date(Date.now() - 91 * 86_400_000)
    await (await sql())`UPDATE "enrollment_activation" SET "created_at" = ${longAgo} WHERE "id" = ${old.activationId}`
    await (await sql())`
      UPDATE "enrollment_activation" SET "status" = 'revoked', "revoked_at" = ${longAgo} WHERE "id" = ${closed.activationId}
    `
    const auditBefore = await auditCount("enrollment_activate", closed.activationId)

    const result = await retention.runEnrollmentRetention()
    expect(result.addressesCleared).toBeGreaterThanOrEqual(1)
    expect(result.activationsPurged).toBeGreaterThanOrEqual(1)
    const [kept] =
      await (await sql())`SELECT "ip_address", "status" FROM "enrollment_activation" WHERE "id" = ${old.activationId}`
    expect(kept?.ip_address).toBeNull()
    expect(kept?.status).toBe("active")
    const purged = await (await sql())`SELECT 1 FROM "enrollment_activation" WHERE "id" = ${closed.activationId}`
    expect(purged.length).toBe(0)
    expect(await auditCount("enrollment_activate", closed.activationId)).toBe(auditBefore)
  })
})
