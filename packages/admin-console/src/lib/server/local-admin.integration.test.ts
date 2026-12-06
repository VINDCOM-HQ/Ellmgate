import { describe, it, expect, beforeAll, afterAll, setDefaultTimeout } from "bun:test"
import { DATABASE_FIXTURE_TIMEOUT_MS } from "./pg-test-timeouts.test-fixture"
import { sql, eq, and, ne, inArray } from "drizzle-orm"
import { db } from "#db"
import { tenantTable, userTable } from "#schema"
import { LocalAdmin } from "./local-admin"

setDefaultTimeout(DATABASE_FIXTURE_TIMEOUT_MS)

async function databaseReachable(): Promise<boolean> {
  try {
    await db().execute(sql`SELECT 1`)
    return true
  } catch {
    return false
  }
}

function isDedicatedTestDatabase(): boolean {
  try {
    const name = new URL(process.env.DATABASE_URL ?? "").pathname.replace(/^\//, "")
    return /test/i.test(name)
  } catch {
    return false
  }
}

const available = isDedicatedTestDatabase() && (await databaseReachable())

if (!available) {
  console.warn(
    "[local-admin.integration] skipped — this suite deletes ALL local users, so it only runs against a dedicated database whose name contains 'test' (set DATABASE_URL accordingly)",
  )
}

const LOCAL_DIRECTORY = "local"

async function removeLocalAdmins(): Promise<void> {
  await db().delete(userTable).where(eq(userTable.authSource, "local"))
}

type SlotState = { readonly displaced: readonly string[]; readonly localTenantExisted: boolean }

async function claimDeploymentSlot(): Promise<SlotState> {
  const deployment = await db()
    .select({ id: tenantTable.id })
    .from(tenantTable)
    .where(and(eq(tenantTable.isDeploymentTenant, true), ne(tenantTable.idpDirectoryId, LOCAL_DIRECTORY)))
  const displaced = deployment.map((row) => row.id)
  if (displaced.length > 0) {
    await db().update(tenantTable).set({ isDeploymentTenant: false }).where(inArray(tenantTable.id, displaced))
  }
  const local = await db()
    .select({ id: tenantTable.id })
    .from(tenantTable)
    .where(eq(tenantTable.idpDirectoryId, LOCAL_DIRECTORY))
    .limit(1)
  return { displaced, localTenantExisted: local.length > 0 }
}

async function releaseDeploymentSlot(state: SlotState): Promise<void> {
  if (!state.localTenantExisted) {
    await db().delete(tenantTable).where(eq(tenantTable.idpDirectoryId, LOCAL_DIRECTORY))
  }
  if (state.displaced.length > 0) {
    await db().update(tenantTable).set({ isDeploymentTenant: false }).where(eq(tenantTable.isDeploymentTenant, true))
    await db()
      .update(tenantTable)
      .set({ isDeploymentTenant: true })
      .where(inArray(tenantTable.id, [...state.displaced]))
  }
}

describe.skipIf(!available)("LocalAdmin (integration — real Postgres)", () => {
  const email = "owner@local.test"
  const password = "violet-kettle-harbour-47"
  let slot: SlotState = { displaced: [], localTenantExisted: true }

  beforeAll(async () => {
    await removeLocalAdmins()
    slot = await claimDeploymentSlot()
  })
  afterAll(async () => {
    await removeLocalAdmins()
    await releaseDeploymentSlot(slot)
  })

  it("reports no local admin on a clean install", async () => {
    expect(await LocalAdmin.exists()).toBe(false)
  })

  it("createOwner provisions the single owner and verifyLogin round-trips", async () => {
    const identity = await LocalAdmin.createOwner({ email, password })
    expect(identity.email).toBe(email)
    expect(identity.userId).toBe(`local:${email}`)
    expect(identity.tenantId).toBeTruthy()

    expect(await LocalAdmin.exists()).toBe(true)

    const ok = await LocalAdmin.verifyLogin({ email, password })
    expect(ok).not.toBeNull()
    expect(ok?.tenantId).toBe(identity.tenantId)
    expect(ok?.userId).toBe(identity.userId)
  })

  it("verifyLogin rejects a wrong password without leaking which field failed", async () => {
    const wrong = await LocalAdmin.verifyLogin({ email, password: "this-is-not-the-password" })
    expect(wrong).toBeNull()
  })

  it("verifyLogin rejects an unknown email", async () => {
    const unknown = await LocalAdmin.verifyLogin({ email: "nobody@local.test", password })
    expect(unknown).toBeNull()
  })

  it("verifyLoginConstantTime round-trips a valid credential to the DB uuid", async () => {
    const identity = await LocalAdmin.verifyLoginConstantTime({ email, password })
    expect(identity).not.toBeNull()
    expect(identity?.email).toBe(email)
    expect(identity?.userUuid).not.toBe(identity?.userId)
    expect(identity?.userId).toBe(`local:${email}`)
  })

  it("verifyLogin reports the owner as is_owner with must_change_password false", async () => {
    const identity = await LocalAdmin.verifyLogin({ email, password })
    expect(identity?.isOwner).toBe(true)
    expect(identity?.mustChangePassword).toBe(false)
  })

  it("createUser provisions a non-owner member that must change its temporary password", async () => {
    const owner = await LocalAdmin.verifyLogin({ email, password })
    expect(owner).not.toBeNull()

    const memberEmail = "member@local.test"
    const memberPassword = "temporary-passphrase-99"
    const member = await LocalAdmin.createUser({
      email: memberEmail,
      password: memberPassword,
      tenantId: owner!.tenantId,
    })
    expect(member.isOwner).toBe(false)
    expect(member.mustChangePassword).toBe(true)
    expect(member.userId).toBe(`local:${memberEmail}`)

    const login = await LocalAdmin.verifyLogin({ email: memberEmail, password: memberPassword })
    expect(login?.isOwner).toBe(false)
    expect(login?.mustChangePassword).toBe(true)
  })

  it("createUser rejects a duplicate email with 409", async () => {
    const owner = await LocalAdmin.verifyLogin({ email, password })
    await expect(
      LocalAdmin.createUser({
        email: "member@local.test",
        password: "another-passphrase-77",
        tenantId: owner!.tenantId,
      }),
    ).rejects.toMatchObject({ status: 409 })
  })

  it("setPassword clears must_change_password and updates the hash", async () => {
    const member = await LocalAdmin.verifyLogin({ email: "member@local.test", password: "temporary-passphrase-99" })
    expect(member).not.toBeNull()
    await LocalAdmin.setPassword({
      userUuid: member!.userUuid,
      newPassword: "chosen-passphrase-55",
      expectedCredentialVersion: member!.credentialVersion,
    })

    const afterOld = await LocalAdmin.verifyLogin({ email: "member@local.test", password: "temporary-passphrase-99" })
    expect(afterOld).toBeNull()

    const afterNew = await LocalAdmin.verifyLogin({ email: "member@local.test", password: "chosen-passphrase-55" })
    expect(afterNew?.mustChangePassword).toBe(false)
  })

  it("an admin reset records who reset it and when, and choosing a password clears the notice", async () => {
    const member = await LocalAdmin.verifyLogin({ email: "member@local.test", password: "chosen-passphrase-55" })
    expect(member).not.toBeNull()
    const resetAt = new Date("2026-11-07T09:30:00.000Z")
    await LocalAdmin.resetToTemporaryPassword({
      tenantId: member!.tenantId,
      userUuid: member!.userUuid,
      temporaryPassword: "reset-temporary-phrase-31",
      email: "member@local.test",
      now: resetAt,
      resetBy: "Owner Person",
    })
    expect(await LocalAdmin.passwordResetNotice({ tenantId: member!.tenantId, userId: member!.userId })).toEqual({
      resetAt,
      resetBy: "Owner Person",
    })

    const reset = await LocalAdmin.verifyLogin({ email: "member@local.test", password: "reset-temporary-phrase-31" })
    await LocalAdmin.setPassword({
      userUuid: reset!.userUuid,
      newPassword: "chosen-again-passphrase-56",
      expectedCredentialVersion: reset!.credentialVersion,
    })
    expect(await LocalAdmin.passwordResetNotice({ tenantId: member!.tenantId, userId: member!.userId })).toBeNull()
  })

  it("a second is_owner row is impossible (single-owner unique index)", async () => {
    const [ownerRow] = await db()
      .select({ tenantId: userTable.tenantId })
      .from(userTable)
      .where(and(eq(userTable.authSource, "local"), eq(userTable.isOwner, true)))
      .limit(1)
    expect(ownerRow).toBeTruthy()

    let rejected = false
    try {
      await db().insert(userTable).values({
        tenantId: ownerRow!.tenantId,
        entraObjectId: "local:second-owner@local.test",
        idpUserId: "local:second-owner@local.test",
        email: "second-owner@local.test",
        displayName: "second",
        authSource: "local",
        isOwner: true,
        mustChangePassword: false,
        passwordHash: "$argon2id$placeholder",
        enabled: true,
      })
    } catch {
      rejected = true
    }
    expect(rejected).toBe(true)

    const owners = await db()
      .select({ id: userTable.id })
      .from(userTable)
      .where(and(eq(userTable.authSource, "local"), eq(userTable.isOwner, true)))
    expect(owners.length).toBe(1)
  })

  it("verifyLoginConstantTime returns null for unknown user and bad password alike", async () => {
    const unknown = await LocalAdmin.verifyLoginConstantTime({ email: "ghost@local.test", password })
    const badPassword = await LocalAdmin.verifyLoginConstantTime({ email, password: "wrong-password-value-1234" })
    expect(unknown).toBeNull()
    expect(badPassword).toBeNull()
  })

  it("enforces a single local admin (second owner is rejected with 403)", async () => {
    await expect(LocalAdmin.createOwner({ email: "second@local.test", password })).rejects.toMatchObject({
      status: 403,
    })
  })

  it("persists an Argon2id hash, never the plaintext password", async () => {
    const [row] = await db()
      .select({ hash: userTable.passwordHash })
      .from(userTable)
      .where(eq(userTable.authSource, "local"))
      .limit(1)
    expect(row?.hash).toBeTruthy()
    expect(row?.hash).toContain("$argon2id$")
    expect(row?.hash).not.toContain(password)
  })

  it("rejects a weak password before writing anything to the database", async () => {
    await removeLocalAdmins()
    await expect(LocalAdmin.createOwner({ email, password: "short" })).rejects.toMatchObject({ status: 400 })
    expect(await LocalAdmin.exists()).toBe(false)
  })
})
