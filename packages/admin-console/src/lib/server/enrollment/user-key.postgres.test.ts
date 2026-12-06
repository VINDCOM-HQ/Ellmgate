import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomUUID } from "node:crypto"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"
import type { PersistInput } from "./user-key-register-service"

const available = await scratchPostgresAvailable()
if (!available) console.warn("[user-key postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))

type Repo = typeof import("./user-key-repository")
type Revocation = typeof import("./user-key-revocation")
type ActivationRevocation = typeof import("./revocation-service")
type Store = typeof import("./activation-store")
type Retention = typeof import("./user-key-retention")
type FeedV2 = typeof import("./revocation-feed-v2")
type Suspension = typeof import("./user-key-suspension")
type KeyStore = typeof import("./user-key-store")
type Admin = typeof import("./user-key-admin")

let scratch: ScratchDatabase | undefined
let repo: Repo
let revocation: Revocation
let activations: ActivationRevocation
let store: Store
let retention: Retention
let feed: FeedV2
let suspension: Suspension
let keyStore: KeyStore
let adminReads: Admin
let tenant = ""
let foreign = ""
let tokenId = ""
let admin = ""

function b64(seed: string): string {
  return Buffer.from(seed.padEnd(32, "k").slice(0, 32)).toString("base64url")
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

async function insertUser(tenantId: string): Promise<string> {
  const id = randomUUID()
  await (await sql())`
    INSERT INTO "user" ("id", "tenant_id", "entra_object_id", "idp_user_id", "email", "display_name")
    VALUES (${id}, ${tenantId}, ${id}, ${id}, ${`${id}@example.test`}, 'User')
  `
  return id
}

async function insertActivation(tenantId: string, token: string, cap: number | null = null): Promise<string> {
  const id = randomUUID()
  await (await sql())`
    INSERT INTO "enrollment_activation" (
      "id", "tenant_id", "token_id", "status", "device_key_pub", "device_key_thumbprint", "user_key_cap"
    ) VALUES (${id}, ${tenantId}, ${token}, 'active', ${b64(`p-${id}`)}, ${b64(`t-${id}`)}, ${cap})
  `
  return id
}

async function insertToken(tenantId: string): Promise<string> {
  const id = randomUUID()
  await (await sql())`
    INSERT INTO "enrollment_token" (
      "id", "tenant_id", "token_class", "enrollment_key_enc", "label", "max_activations", "hourly_cap", "expires_at",
      "created_by"
    ) VALUES (${id}, ${tenantId}, 'bulk', 'ek2:test', 'pg-suite', 1000, 1000, ${new Date(Date.now() + 86_400_000)}, ${randomUUID()})
  `
  return id
}

function input(activationId: string, userId: string, overrides: Partial<PersistInput> = {}): PersistInput {
  const seed = randomUUID()
  return {
    tenantId: tenant,
    activationId,
    user: { kind: "existing", id: userId },
    osAccount: b64("os-default"),
    keyPub: b64(`pub-${seed}`),
    keyThumbprint: b64(`th-${seed}`),
    binding: "asserted",
    attestedAt: null,
    platform: "windows",
    agentVersion: "1.0.0",
    capDefault: 25,
    clientAddress: "203.0.113.20",
    now: new Date(),
    ...overrides,
  }
}

async function keys(activationId: string) {
  return (await sql())`SELECT * FROM "enrollment_user_key" WHERE "activation_id" = ${activationId} ORDER BY "created_at", "id"`
}

async function auditCount(action: string, resourceId?: string): Promise<number> {
  const rows = resourceId
    ? await (await sql())`SELECT count(*)::int AS n FROM "audit_trail" WHERE "action" = ${action} AND "resource_id" = ${resourceId}`
    : await (await sql())`SELECT count(*)::int AS n FROM "audit_trail" WHERE "action" = ${action}`
  return Number(rows[0]?.n ?? 0)
}

describe.skipIf(!available)("user keys (real Postgres)", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("user_keys"), () => true)
    await scratch.migrate()
    process.env.DATABASE_URL = scratch.url
    repo = await import("./user-key-repository")
    revocation = await import("./user-key-revocation")
    activations = await import("./revocation-service")
    store = await import("./activation-store")
    retention = await import("./user-key-retention")
    feed = await import("./revocation-feed-v2")
    suspension = await import("./user-key-suspension")
    keyStore = await import("./user-key-store")
    adminReads = await import("./user-key-admin")
    tenant = await insertTenant("deployment")
    foreign = await insertTenant("foreign-control")
    tokenId = await insertToken(tenant)
    admin = await insertUser(tenant)
  }, 180_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  test("registers, audits and supersedes the previous key for the same user and OS account", async () => {
    const activation = await insertActivation(tenant, tokenId)
    const user = await insertUser(tenant)
    const first = await repo.persistUserKey(input(activation, user))
    expect(first).toMatchObject({ ok: true, supersedes: null })
    const second = await repo.persistUserKey(input(activation, user))
    expect(second.ok).toBe(true)
    if (!first.ok || !second.ok) return
    expect(second.supersedes).toBe(first.userKeyId)
    const rows = await keys(activation)
    expect(rows.map((row) => [row.status, row.status_reason])).toEqual([
      ["superseded", "superseded"],
      ["active", null],
    ])
    expect(rows[0]?.superseded_by).toBe(second.userKeyId)
    expect(await auditCount("enrollment_user_key_register", second.userKeyId)).toBe(1)
    expect(await auditCount("enrollment_user_key_supersede", first.userKeyId)).toBe(1)
    const other = await repo.persistUserKey(input(activation, user, { osAccount: b64("os-other") }))
    expect(other).toMatchObject({ ok: true, supersedes: null })
  })

  test("asserted keys never exceed the cap and attested keys evict the least recently seen asserted key", async () => {
    const activation = await insertActivation(tenant, tokenId, 2)
    const users = [
      await insertUser(tenant),
      await insertUser(tenant),
      await insertUser(tenant),
      await insertUser(tenant),
    ]
    const asserted = await repo.persistUserKey(input(activation, users[0]!))
    await repo.persistUserKey(input(activation, users[1]!, { binding: "machine_attested", attestedAt: new Date() }))
    expect(await repo.persistUserKey(input(activation, users[2]!))).toEqual({ ok: false, reason: "cap_reached" })
    expect(await auditCount("enrollment_user_key_cap_reached", activation)).toBe(1)
    expect(await repo.persistUserKey(input(activation, users[2]!))).toEqual({ ok: false, reason: "cap_reached" })
    expect(await auditCount("enrollment_user_key_cap_reached", activation)).toBe(1)
    const attested = await repo.persistUserKey(
      input(activation, users[2]!, { binding: "machine_attested", attestedAt: new Date() }),
    )
    expect(attested.ok).toBe(true)
    const rows = await keys(activation)
    const evicted = rows.find((row) => asserted.ok && row.id === asserted.userKeyId)
    expect([evicted?.status, evicted?.status_reason]).toEqual(["revoked", "cap_evicted"])
    expect(
      await repo.persistUserKey(input(activation, users[3]!, { binding: "machine_attested", attestedAt: new Date() })),
    ).toEqual({ ok: false, reason: "cap_reached" })
    expect(rows.filter((row) => row.status === "active")).toHaveLength(2)
  })

  test("parallel registrations at the cap never exceed it and the same tuple keeps exactly one active key", async () => {
    const activation = await insertActivation(tenant, tokenId, 3)
    const users = await Promise.all(Array.from({ length: 8 }, () => insertUser(tenant)))
    await Promise.all(users.map((user) => repo.persistUserKey(input(activation, user))))
    const active = (await keys(activation)).filter((row) => row.status === "active")
    expect(active).toHaveLength(3)
    const single = await insertActivation(tenant, tokenId)
    const user = await insertUser(tenant)
    await Promise.all(Array.from({ length: 6 }, () => repo.persistUserKey(input(single, user))))
    expect((await keys(single)).filter((row) => row.status === "active")).toHaveLength(1)
  })

  test("an unprovisioned caller is created inside the registration transaction, never by a refused one", async () => {
    const subject = `idp-${randomUUID()}`
    const provision = { kind: "provision" as const, subject, email: `${subject}@example.test` }
    const inactive = randomUUID()
    expect(await repo.persistUserKey({ ...input(inactive, admin), user: provision })).toEqual({
      ok: false,
      reason: "activation_inactive",
    })
    const none = await (await sql())`SELECT count(*)::int AS n FROM "user" WHERE "idp_user_id" = ${subject}`
    expect(Number(none[0]?.n)).toBe(0)
    const activation = await insertActivation(tenant, tokenId)
    const registered = await repo.persistUserKey({ ...input(activation, admin), user: provision })
    expect(registered.ok).toBe(true)
    if (!registered.ok) return
    const created = await (await sql())`SELECT "id", "tenant_id" FROM "user" WHERE "idp_user_id" = ${subject}`
    expect(created).toHaveLength(1)
    expect(created[0]?.id).toBe(registered.userId)
    expect(created[0]?.tenant_id).toBe(tenant)
    expect((await keys(activation))[0]?.user_id).toBe(registered.userId)
  })

  test("a key thumbprint can never be registered twice, even after revocation", async () => {
    const activation = await insertActivation(tenant, tokenId)
    const user = await insertUser(tenant)
    const first = input(activation, user)
    expect((await repo.persistUserKey(first)).ok).toBe(true)
    expect(await repo.userKeyThumbprintInUse(first.keyThumbprint)).toBe(true)
    expect(
      await repo.persistUserKey({
        ...input(activation, user, { osAccount: b64("x") }),
        keyThumbprint: first.keyThumbprint,
      }),
    ).toEqual({
      ok: false,
      reason: "key_reused",
    })
  })

  test("admin revocation with a block stops re-registration until the block is cleared", async () => {
    const activation = await insertActivation(tenant, tokenId)
    const user = await insertUser(tenant)
    const registered = await repo.persistUserKey(input(activation, user))
    if (!registered.ok) throw new Error("registration failed")
    const actor = { userUuid: admin, auditId: admin, email: "admin@example.test", clientAddress: "198.51.100.1" }
    const result = await revocation.revokeUserKeyByAdmin({
      tenantId: tenant,
      userKeyId: registered.userKeyId,
      block: true,
      actor,
    })
    expect(result).toMatchObject({ found: true, revoked: true, blocked: true })
    expect(await repo.isUserKeyBlocked(activation, user)).toBe(true)
    expect(await repo.persistUserKey(input(activation, user))).toEqual({ ok: false, reason: "blocked" })
    expect(
      await revocation.clearUserKeyBlock({ tenantId: foreign, activationId: activation, userId: user, actor }),
    ).toBe(false)
    expect(
      await revocation.clearUserKeyBlock({ tenantId: tenant, activationId: activation, userId: user, actor }),
    ).toBe(true)
    expect(await auditCount("enrollment_user_key_block_clear", activation)).toBe(1)
    expect((await repo.persistUserKey(input(activation, user))).ok).toBe(true)
  })

  test("a foreign-tenant id is not found by the admin revocation and leaves the key active", async () => {
    const activation = await insertActivation(tenant, tokenId)
    const user = await insertUser(tenant)
    const registered = await repo.persistUserKey(input(activation, user))
    if (!registered.ok) throw new Error("registration failed")
    const actor = { userUuid: null, auditId: foreign, email: null, clientAddress: "198.51.100.2" }
    expect(
      await revocation.revokeUserKeyByAdmin({ tenantId: foreign, userKeyId: registered.userKeyId, block: true, actor }),
    ).toMatchObject({ found: false })
    expect((await keys(activation))[0]?.status).toBe("active")
  })

  test("revoking a machine revokes every active user key in the same transaction", async () => {
    const activation = await insertActivation(tenant, tokenId)
    const users = [await insertUser(tenant), await insertUser(tenant)]
    for (const user of users) await repo.persistUserKey(input(activation, user))
    const result = await activations.revokeActivations({
      tenantId: tenant,
      actorUserId: admin,
      actorAuditId: admin,
      actorEmail: null,
      clientAddress: "198.51.100.3",
      scope: { kind: "ids", ids: [activation] },
      now: new Date(),
    })
    expect(result.revokedIds).toEqual([activation])
    expect(result.userKeysRevoked).toBe(2)
    const rows = await keys(activation)
    expect(rows.every((row) => row.status === "revoked" && row.status_reason === "machine_revoked")).toBe(true)
    expect(await auditCount("enrollment_user_key_revoke")).toBeGreaterThanOrEqual(2)
    expect(await repo.persistUserKey(input(activation, users[0]!))).toEqual({
      ok: false,
      reason: "activation_inactive",
    })
  })

  test("a revoke racing a registration leaves no active key under a revoked activation", async () => {
    const activation = await insertActivation(tenant, tokenId)
    const users = await Promise.all(Array.from({ length: 5 }, () => insertUser(tenant)))
    await Promise.all([
      ...users.map((user) => repo.persistUserKey(input(activation, user))),
      activations.revokeActivations({
        tenantId: tenant,
        actorUserId: admin,
        actorAuditId: admin,
        actorEmail: null,
        clientAddress: "198.51.100.3",
        scope: { kind: "ids", ids: [activation] },
        now: new Date(),
      }),
    ])
    expect((await keys(activation)).filter((row) => row.status === "active")).toHaveLength(0)
  })

  test("unenrolment revokes user keys with machine_unenrolled", async () => {
    const activation = await insertActivation(tenant, tokenId)
    const user = await insertUser(tenant)
    await repo.persistUserKey(input(activation, user))
    const [row] = await (await sql())`SELECT * FROM "enrollment_activation" WHERE "id" = ${activation}`
    await store.markUnenrolled({
      activation: {
        id: activation,
        tenantId: tenant,
        status: "active",
        deviceKeyPub: String(row?.device_key_pub),
        deviceKeyThumbprint: String(row?.device_key_thumbprint),
        revokedAt: null,
        makThumbprint: null,
        scope: null,
      },
      clientAddress: "198.51.100.4",
      now: new Date(),
    })
    expect((await keys(activation)).map((key) => key.status_reason)).toEqual(["machine_unenrolled"])
  })

  test("suspension-style revocation revokes a user's keys on every machine without blocking", async () => {
    const machines = [await insertActivation(tenant, tokenId), await insertActivation(tenant, tokenId)]
    const user = await insertUser(tenant)
    for (const activation of machines) await repo.persistUserKey(input(activation, user))
    const count = await revocation.revokeUserKeysForUser({
      tenantId: tenant,
      userId: user,
      reason: "user_suspended",
      actor: null,
    })
    expect(count).toBe(2)
    for (const activation of machines) {
      expect((await keys(activation))[0]?.status_reason).toBe("user_suspended")
      expect(await repo.isUserKeyBlocked(activation, user)).toBe(false)
    }
    expect((await repo.persistUserKey(input(machines[0]!, user))).ok).toBe(true)
  })

  test("deleting a user with active keys fails unless the keys were revoked first", async () => {
    const activation = await insertActivation(tenant, tokenId)
    const user = await insertUser(tenant)
    await repo.persistUserKey(input(activation, user))
    const connection = await sql()
    const failure = await Promise.resolve()
      .then(() => connection.begin((tx) => tx`DELETE FROM "user" WHERE "id" = ${user}`))
      .then(
        () => null,
        (error: { code?: string }) => error.code ?? "unknown",
      )
    expect(failure).toBe("23514")
    await revocation.deleteUserRevokingKeys({ tenantId: tenant, userId: user, actor: null })
    expect(await (await sql())`SELECT 1 FROM "user" WHERE "id" = ${user}`).toHaveLength(0)
    expect((await keys(activation))[0]?.status_reason).toBe("user_deleted")
  })

  test("dormant keys expire, appear in the feed and closed keys are purged after 90 days without touching audit", async () => {
    const activation = await insertActivation(tenant, tokenId)
    const user = await insertUser(tenant)
    const registered = await repo.persistUserKey(input(activation, user))
    if (!registered.ok) throw new Error("registration failed")
    const longAgo = new Date(Date.now() - 91 * 86_400_000)
    await (await sql())`UPDATE "enrollment_user_key" SET "last_seen_at" = ${longAgo} WHERE "id" = ${registered.userKeyId}`
    expect(await retention.expireDormantUserKeysBatch(1000)).toBeGreaterThanOrEqual(1)
    const [expired] = await (await sql())`SELECT * FROM "enrollment_user_key" WHERE "id" = ${registered.userKeyId}`
    expect([expired?.status, expired?.status_reason]).toEqual(["expired", "dormant"])
    expect(await auditCount("enrollment_user_key_expire", registered.userKeyId)).toBe(1)

    const page = await feed.listRevocationsV2({ tenantId: tenant, after: null, limit: 1000 })
    expect(page.entries.some((entry) => entry.kind === "user_key" && entry.userKeyId === registered.userKeyId)).toBe(
      true,
    )

    await (await sql())`UPDATE "enrollment_user_key" SET "closed_at" = ${longAgo} WHERE "id" = ${registered.userKeyId}`
    expect(await retention.purgeClosedUserKeysBatch(1000)).toBeGreaterThanOrEqual(1)
    expect(await (await sql())`SELECT 1 FROM "enrollment_user_key" WHERE "id" = ${registered.userKeyId}`).toHaveLength(
      0,
    )
    expect(await auditCount("enrollment_user_key_register", registered.userKeyId)).toBe(1)
  })

  test("feed v2 pages machine and user-key revocations in (revokedAt, kind, id) order and never shows foreign rows", async () => {
    const foreignToken = await insertToken(foreign)
    const foreignActivation = await insertActivation(foreign, foreignToken)
    const foreignUser = await insertUser(foreign)
    await repo.persistUserKey({ ...input(foreignActivation, foreignUser), tenantId: foreign })
    await activations.revokeActivations({
      tenantId: foreign,
      actorUserId: null,
      actorAuditId: foreign,
      actorEmail: null,
      clientAddress: "198.51.100.9",
      scope: { kind: "ids", ids: [foreignActivation] },
      now: new Date(),
    })
    const all: Awaited<ReturnType<FeedV2["listRevocationsV2"]>>["entries"] = []
    const keyOf = (entry: (typeof all)[number]) =>
      `${entry.revokedAt}|${entry.kind}|${entry.kind === "user_key" ? entry.userKeyId : entry.enrollmentId}`
    let cursor: Parameters<FeedV2["listRevocationsV2"]>[0]["after"] = null
    for (let pageIndex = 0; pageIndex < 100; pageIndex += 1) {
      const page = await feed.listRevocationsV2({ tenantId: tenant, after: cursor, limit: 4 })
      const pageKeys = page.entries.map(keyOf)
      expect(pageKeys).toEqual([...pageKeys].sort())
      all.push(...page.entries)
      if (!page.last) break
      cursor = page.last
    }
    const unpaged = await feed.listRevocationsV2({ tenantId: tenant, after: null, limit: 1000 })
    expect([...new Set(all.map(keyOf))].sort()).toEqual(unpaged.entries.map(keyOf))
    expect(all.some((entry) => entry.enrollmentId === foreignActivation)).toBe(false)
    expect(all.some((entry) => entry.kind === "enrollment")).toBe(true)
    expect(all.some((entry) => entry.kind === "user_key")).toBe(true)
  })

  test("an admin revoke with block racing re-registration leaves the user with no active key on that machine", async () => {
    for (let round = 0; round < 5; round += 1) {
      const activation = await insertActivation(tenant, tokenId)
      const user = await insertUser(tenant)
      const first = await repo.persistUserKey(input(activation, user))
      if (!first.ok) throw new Error("registration failed")
      const actor = { userUuid: admin, auditId: admin, email: null, clientAddress: "198.51.100.11" }
      await Promise.all([
        repo.persistUserKey(input(activation, user)),
        revocation.revokeUserKeyByAdmin({ tenantId: tenant, userKeyId: first.userKeyId, block: true, actor }),
        repo.persistUserKey(input(activation, user)),
      ])
      const active = (await keys(activation)).filter((row) => row.status === "active" && row.user_id === user)
      expect(active).toHaveLength(0)
      expect(await repo.isUserKeyBlocked(activation, user)).toBe(true)
    }
  })

  test("a suspension racing registrations leaves the user with no active key anywhere", async () => {
    for (let round = 0; round < 5; round += 1) {
      const machines = [
        await insertActivation(tenant, tokenId),
        await insertActivation(tenant, tokenId),
        await insertActivation(tenant, tokenId),
      ]
      const user = await insertUser(tenant)
      await repo.persistUserKey(input(machines[0]!, user))
      const actor = { actorId: admin, actorEmail: null, ipAddress: null }
      await Promise.all([
        ...machines.map((activation) => repo.persistUserKey(input(activation, user))),
        suspension.suspendAndRevokeUserKeys({
          tenantId: tenant,
          userId: user,
          actor,
          closedBy: admin,
          now: new Date(),
          suspendedAt: new Date(),
          suspendedBy: admin,
        }),
        ...machines.map((activation) => repo.persistUserKey(input(activation, user, { osAccount: b64("os-race") }))),
      ])
      const active = await (await sql())`
        SELECT 1 FROM "enrollment_user_key" WHERE "user_id" = ${user} AND "status" = 'active'
      `
      expect(active).toHaveLength(0)
      expect(await repo.persistUserKey(input(machines[1]!, user))).toEqual({ ok: false, reason: "suspended" })
    }
  })

  test("one user can hold at most three active keys on one machine", async () => {
    const activation = await insertActivation(tenant, tokenId)
    const user = await insertUser(tenant)
    for (const os of ["one", "two", "three"]) {
      expect((await repo.persistUserKey(input(activation, user, { osAccount: b64(`os-${os}`) }))).ok).toBe(true)
    }
    expect(await repo.persistUserKey(input(activation, user, { osAccount: b64("os-four") }))).toEqual({
      ok: false,
      reason: "user_limit",
    })
    expect((await repo.persistUserKey(input(activation, user, { osAccount: b64("os-one") }))).ok).toBe(true)
  })

  test("a heartbeat attestation never re-attests a key once the machine's MAK has been replaced", async () => {
    const activation = await insertActivation(tenant, tokenId)
    const user = await insertUser(tenant)
    const registered = await repo.persistUserKey(input(activation, user))
    if (!registered.ok) throw new Error("registration failed")
    const mak = { kty: "EC", crv: "P-256", x: "x", y: "y" }
    await (await sql())`
      UPDATE "enrollment_activation"
      SET "mak_pub" = ${(await sql()).json(mak)}, "mak_thumbprint" = ${b64("current-mak")}, "mak_protection" = 'tpm',
          "mak_registered_at" = now()
      WHERE "id" = ${activation}
    `
    const stale = await keyStore.findUserKeyRecord(registered.userKeyId)
    if (!stale) throw new Error("key missing")
    const deps = keyStore.userKeyProofDeps({ tenantId: tenant, subject: null, clientAddress: "198.51.100.12" })
    await deps.recordAttestation(
      { ...stale, activation: { ...stale.activation, makThumbprint: b64("old-mak") } },
      new Date(),
    )
    expect((await keys(activation))[0]?.binding).toBe("asserted")
    await deps.recordAttestation(stale, new Date())
    expect((await keys(activation))[0]?.binding).toBe("machine_attested")
  })

  test("feed v2 re-reads a trailing window so a key closed by a slow commit behind the cursor is still delivered", async () => {
    const first = await feed.listRevocationsV2({ tenantId: tenant, after: null, limit: 1000 })
    const position = first.last?.streams.user_key?.fresh
    if (!first.last || !position) throw new Error("expected user key revocations")
    const activation = await insertActivation(tenant, tokenId)
    const user = await insertUser(tenant)
    const registered = await repo.persistUserKey(input(activation, user))
    if (!registered.ok) throw new Error("registration failed")
    const late = new Date(new Date(position.t).getTime() - 30_000)
    await (await sql())`
      UPDATE "enrollment_user_key" SET "status" = 'revoked', "status_reason" = 'admin', "closed_at" = ${late}
      WHERE "id" = ${registered.userKeyId}
    `
    const next = await feed.listRevocationsV2({ tenantId: tenant, after: first.last, limit: 1000 })
    expect(next.entries.some((entry) => entry.kind === "user_key" && entry.userKeyId === registered.userKeyId)).toBe(
      true,
    )
  })

  test("readiness counts only user-scope activations as user enrolments", async () => {
    const own = await insertTenant("readiness")
    const ownToken = await insertToken(own)
    const userScoped = await insertActivation(own, ownToken)
    const unknownScope = await insertActivation(own, ownToken)
    await (await sql())`UPDATE "enrollment_activation" SET "scope" = 'user' WHERE "id" = ${userScoped}`
    const enrolledUser = await insertUser(own)
    const legacyUser = await insertUser(own)
    for (const [user, activation] of [
      [enrolledUser, userScoped],
      [legacyUser, unknownScope],
    ] as const) {
      await (await sql())`
        INSERT INTO "agent_registration" (
          "tenant_id", "user_id", "hostname", "agent_version", "enrollment_activation_id", "last_heartbeat_at"
        ) VALUES (${own}, ${user}, 'readiness-host', '1.0.0', ${activation}, now())
      `
    }
    const readiness = await adminReads.enrolledDeviceReadiness(own, new Date(), 7)
    expect(readiness.counts.userEnrollment).toBe(1)
    expect(readiness.counts.asserted).toBe(1)
  })

  test("the feed re-sends delivered entries that have not settled yet, oldest first and up to the replay depth", async () => {
    const own = await insertTenant("overlap")
    const ownToken = await insertToken(own)
    const activation = await insertActivation(own, ownToken)
    const cursorAt = new Date()
    const base = cursorAt.getTime() - 1_000
    for (let index = 0; index < 150; index += 1) {
      const id = randomUUID()
      await (await sql())`
        INSERT INTO "enrollment_user_key" (
          "id", "tenant_id", "activation_id", "os_account", "key_pub", "key_thumbprint", "binding", "status", "closed_at"
        ) VALUES (
          ${id}, ${own}, ${activation}, ${b64("os-overlap")}, ${b64(`op-${id}`)}, ${b64(`ot-${id}`)}, 'asserted', 'revoked',
          ${new Date(base - index * 500)}
        )
      `
    }
    const cursor = {
      floor: null,
      streams: {
        user_key: {
          fresh: { t: cursorAt.toISOString(), k: "user_key" as const, id: "ffffffff-ffff-4fff-bfff-ffffffffffff" },
        },
      },
    }
    const page = await feed.listRevocationsV2({ tenantId: own, after: cursor, limit: 1000 })
    expect(page.entries).toHaveLength(100)
    const times = page.entries.map((entry) => Date.parse(entry.revokedAt))
    expect(times).toEqual([...times].sort((left, right) => left - right))
    expect(Math.min(...times)).toBe(base - 149 * 500)
    expect(page.last).toBeNull()
  })

  test("the feed overlap still works with a page size of one and the cursor keeps advancing", async () => {
    const own = await insertTenant("overlap-one")
    const ownToken = await insertToken(own)
    const activation = await insertActivation(own, ownToken)
    const cursorAt = new Date(Date.now() - 10_000)
    const insertClosed = async (closedAt: Date) => {
      const id = randomUUID()
      await (await sql())`
        INSERT INTO "enrollment_user_key" (
          "id", "tenant_id", "activation_id", "os_account", "key_pub", "key_thumbprint", "binding", "status", "closed_at"
        ) VALUES (
          ${id}, ${own}, ${activation}, ${b64("os-one")}, ${b64(`p1-${id}`)}, ${b64(`t1-${id}`)}, 'asserted', 'revoked', ${closedAt}
        )
      `
      return id
    }
    const late = await insertClosed(new Date(cursorAt.getTime() - 5_000))
    const fresh = await insertClosed(new Date(cursorAt.getTime() + 5_000))
    const cursor = {
      floor: null,
      streams: {
        user_key: {
          fresh: { t: cursorAt.toISOString(), k: "user_key" as const, id: "ffffffff-ffff-4fff-bfff-ffffffffffff" },
        },
      },
    }
    const page = await feed.listRevocationsV2({ tenantId: own, after: cursor, limit: 1 })
    const ids = page.entries.map((entry) => (entry.kind === "user_key" ? entry.userKeyId : entry.enrollmentId))
    expect(ids).toEqual([late, fresh])
    expect(page.last?.streams.user_key?.fresh.id).toBe(fresh)
  })

  test("a bulk machine revoke racing registrations on several machines never deadlocks or leaves an active key", async () => {
    for (let round = 0; round < 3; round += 1) {
      const machines = await Promise.all(Array.from({ length: 4 }, () => insertActivation(tenant, tokenId)))
      const users = await Promise.all(Array.from({ length: 4 }, () => insertUser(tenant)))
      const outcomes = await Promise.allSettled([
        ...machines.flatMap((activation) => users.map((user) => repo.persistUserKey(input(activation, user)))),
        activations.revokeActivations({
          tenantId: tenant,
          actorUserId: admin,
          actorAuditId: admin,
          actorEmail: null,
          clientAddress: "198.51.100.13",
          scope: { kind: "ids", ids: [...machines].reverse() },
          now: new Date(),
        }),
      ])
      expect(outcomes.filter((outcome) => outcome.status === "rejected")).toEqual([])
      for (const activation of machines) {
        expect((await keys(activation)).filter((row) => row.status === "active")).toHaveLength(0)
      }
    }
  })
})
