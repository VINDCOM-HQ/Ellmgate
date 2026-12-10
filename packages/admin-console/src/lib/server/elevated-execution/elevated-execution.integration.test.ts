import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { eq, sql } from "drizzle-orm"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { DATABASE_FIXTURE_TIMEOUT_MS } from "../pg-test-timeouts.test-fixture"

setDefaultTimeout(DATABASE_FIXTURE_TIMEOUT_MS)

const TENANT = "3e7c1a10-0000-4000-8000-00000000e001"
const OTHER_TENANT = "3e7c1a10-0000-4000-8000-00000000e009"
const USER = "3e7c1a10-0000-4000-8000-00000000e002"
const TOKEN = "3e7c1a10-0000-4000-8000-00000000e003"
const ACTIVATION = "3e7c1a10-0000-4000-8000-00000000e004"
const TWIN = "3e7c1a10-0000-4000-8000-00000000e005"
const ENTRY = "3e7c1a10-0000-4000-8000-00000000e006"
const FOREIGN_ACTIVATION = "3e7c1a10-0000-4000-8000-00000000e007"
const FOREIGN_TOKEN = "3e7c1a10-0000-4000-8000-00000000e008"
const DEVICE_THUMB = "e".repeat(43)

function isDedicatedTestDatabase(): boolean {
  try {
    return /test/i.test(new URL(process.env.DATABASE_URL ?? "").pathname)
  } catch {
    return false
  }
}

async function databaseReachable(): Promise<boolean> {
  try {
    const { db } = await import("#db")
    await db().execute(sql`SELECT 1 FROM "elevated_execution_entry" LIMIT 1`)
    return true
  } catch {
    return false
  }
}

const available = isDedicatedTestDatabase() && (await databaseReachable())

if (!available) {
  console.warn("[elevated-execution.integration] skipped: needs a migrated database whose name contains 'test'")
}

async function seedTenant(id: string, tokenId: string, activationId: string, thumb: string, hostname: string) {
  const { db } = await import("#db")
  const { tenantTable, enrollmentTokenTable, enrollmentActivationTable } = await import("#schema")
  await db().delete(tenantTable).where(eq(tenantTable.id, id))
  await db()
    .insert(tenantTable)
    .values({
      id,
      name: `Elevated ${id}`,
      slug: `elevated-${id}`,
      entraDirectoryId: id,
      idpDirectoryId: id,
      auditSigningKeyEnc: await testAuditSigningKeyEnc(),
    })
  await db().insert(enrollmentTokenTable).values({
    id: tokenId,
    tenantId: id,
    tokenClass: "bulk",
    enrollmentKeyEnc: "sealed",
    label: "Build servers",
    maxActivations: 10,
    hourlyCap: 10,
    expiresAt: new Date(Date.now() + 30 * 86_400_000),
    createdBy: id,
  })
  await db().insert(enrollmentActivationTable).values({
    id: activationId,
    tenantId: id,
    tokenId,
    deviceKeyPub: thumb,
    deviceKeyThumbprint: thumb,
    hostname,
    platform: "linux",
  })
}

async function seed(): Promise<void> {
  const { db } = await import("#db")
  const { userTable, enrollmentActivationTable, elevatedExecutionEntryTable, agentRegistrationTable } = await import(
    "#schema"
  )
  await seedTenant(TENANT, TOKEN, ACTIVATION, DEVICE_THUMB, "Build-01")
  await seedTenant(OTHER_TENANT, FOREIGN_TOKEN, FOREIGN_ACTIVATION, "f".repeat(43), "build-01")
  await db().insert(userTable).values({
    id: USER,
    tenantId: TENANT,
    entraObjectId: USER,
    idpUserId: "local:elevated@ellmgate.invalid",
    email: "elevated@ellmgate.invalid",
    displayName: "Elevated Operator",
    authSource: "local",
    enabled: true,
  })
  await db().insert(enrollmentActivationTable).values({
    id: TWIN,
    tenantId: TENANT,
    tokenId: TOKEN,
    status: "revoked",
    revokedAt: new Date(),
    deviceKeyPub: "t".repeat(43),
    deviceKeyThumbprint: "t".repeat(43),
    hostname: "build-01",
  })
  await db()
    .insert(elevatedExecutionEntryTable)
    .values({
      id: ENTRY,
      tenantId: TENANT,
      mode: "approve",
      people: { kind: "selected", userIds: [USER], roleIds: [] },
      devices: { kind: "selected", activationIds: [], tokenIds: [], hostnames: ["build-01"] },
    })
  await db().insert(agentRegistrationTable).values({
    tenantId: TENANT,
    userId: USER,
    hostname: "Build-01",
    agentVersion: "1.0.0",
    agentType: "tui",
    lastHeartbeatAt: new Date(),
    enrollmentActivationId: ACTIVATION,
    executionElevated: true,
    executionKinds: ["root"],
    executionReportedAt: new Date(),
  })
}

async function cleanUp(): Promise<void> {
  const { db } = await import("#db")
  const { tenantTable } = await import("#schema")
  await db().delete(tenantTable).where(eq(tenantTable.id, TENANT))
  await db().delete(tenantTable).where(eq(tenantTable.id, OTHER_TENANT))
}

describe.skipIf(!available)("elevated execution against real PostgreSQL", () => {
  beforeAll(seed)
  afterAll(cleanUp)

  test("matches a hostname bound at enrolment, unique among active devices of the tenant and reported now", async () => {
    const { resolveElevatedExecution } = await import("./resolve")
    const request = {
      tenantId: TENANT,
      subject: USER,
      userId: USER,
      roleIds: [],
      enrollment: { activation: { id: ACTIVATION, deviceKeyThumbprint: DEVICE_THUMB }, userKey: null },
    }
    const reported = await resolveElevatedExecution({ ...request, reportedHostname: "build-01" })
    expect(reported.managed).toEqual({
      mode: "approve",
      privilegeEscalation: "controls",
      boundTo: { subject: USER, deviceKeyThumbprint: DEVICE_THUMB },
    })
    expect(reported.decidedBy).toBe(ENTRY)
    expect((await resolveElevatedExecution({ ...request, reportedHostname: "other" })).managed.mode).toBe("refuse")
  })

  test("refuses the hostname once a second active device of the tenant holds it", async () => {
    const { db } = await import("#db")
    const { enrollmentActivationTable } = await import("#schema")
    const { resolveElevatedExecution } = await import("./resolve")
    await db().update(enrollmentActivationTable).set({ status: "active" }).where(eq(enrollmentActivationTable.id, TWIN))
    try {
      const resolved = await resolveElevatedExecution({
        tenantId: TENANT,
        subject: USER,
        userId: USER,
        roleIds: [],
        enrollment: { activation: { id: ACTIVATION, deviceKeyThumbprint: DEVICE_THUMB }, userKey: null },
        reportedHostname: "build-01",
      })
      expect(resolved.managed.mode).toBe("refuse")
    } finally {
      await db()
        .update(enrollmentActivationTable)
        .set({ status: "revoked" })
        .where(eq(enrollmentActivationTable.id, TWIN))
    }
  })

  test("refuses an activation proved in another tenant", async () => {
    const { resolveElevatedExecution } = await import("./resolve")
    const resolved = await resolveElevatedExecution({
      tenantId: TENANT,
      subject: USER,
      userId: USER,
      roleIds: [],
      enrollment: { activation: { id: FOREIGN_ACTIVATION, deviceKeyThumbprint: "f".repeat(43) }, userKey: null },
      reportedHostname: "build-01",
    })
    expect(resolved.managed.mode).toBe("refuse")
  })

  test("lists only this tenant's targets and refuses foreign ids", async () => {
    const { loadTargets, assertTargetsInTenant } = await import("./targets")
    const targets = await loadTargets(TENANT)
    expect(targets.devices.map((device) => device.id)).toEqual([ACTIVATION])
    expect(targets.groups.map((group) => group.id)).toEqual([TOKEN])
    const input = {
      mode: "allow" as const,
      people: { kind: "anyone" as const },
      devices: { kind: "selected" as const, activationIds: [FOREIGN_ACTIVATION], tokenIds: [], hostnames: [] },
      requireHardwareKey: false,
      expiresAt: null,
      note: "",
      enabled: true,
    }
    await expect(assertTargetsInTenant(TENANT, input)).rejects.toMatchObject({ status: 400 })
    await expect(
      assertTargetsInTenant(TENANT, { ...input, devices: { ...input.devices, activationIds: [ACTIVATION] } }),
    ).resolves.toBeUndefined()
  })

  test("reports the elevated device with the result its person gets there", async () => {
    const { listElevatedReports } = await import("./reports")
    const reports = await listElevatedReports(TENANT)
    expect(reports).toHaveLength(1)
    expect(reports[0]).toMatchObject({ hostname: "Build-01", kinds: ["root"], mode: "approve", decidedBy: ENTRY })
    expect(await listElevatedReports(OTHER_TENANT)).toEqual([])
  })

  test("checks the effective result for a person and device", async () => {
    const { effectiveFor } = await import("./effective")
    expect(await effectiveFor(TENANT, USER, ACTIVATION)).toMatchObject({ mode: "approve", decidedBy: ENTRY })
    await expect(effectiveFor(TENANT, USER, FOREIGN_ACTIVATION)).rejects.toMatchObject({ status: 404 })
  })
})
