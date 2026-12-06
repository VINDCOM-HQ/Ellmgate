import { afterAll, beforeEach, describe, expect, mock, test, setDefaultTimeout } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { DATABASE_FIXTURE_TIMEOUT_MS } from "./pg-test-timeouts.test-fixture"
import { and, eq, sql } from "drizzle-orm"
import * as actualModelsDev from "./models-dev"
import { modelsDevFixture } from "./model-limits.test-fixture"

const realModelsDev = { ...actualModelsDev }
mock.module("#lib/server/models-dev.ts", () => modelsDevFixture(realModelsDev))

setDefaultTimeout(DATABASE_FIXTURE_TIMEOUT_MS)

const TENANT_ID = "3e7c1a10-0000-4000-8000-000000000101"
const USER_ID = "3e7c1a10-0000-4000-8000-000000000102"
const ROLE_ID = "3e7c1a10-0000-4000-8000-000000000103"
const KEY_ID = "3e7c1a10-0000-4000-8000-000000000104"
const OLDER_GRANT_ID = "3e7c1a10-0000-4000-8000-000000000105"
const NEWER_GRANT_ID = "3e7c1a10-0000-4000-8000-000000000106"
const OLDER_ASSIGNMENT_ID = "3e7c1a10-0000-4000-8000-000000000107"
const NEWER_ASSIGNMENT_ID = "3e7c1a10-0000-4000-8000-000000000108"

const OLDER_AT = new Date("2025-01-01T00:00:00.000Z")
const NEWER_AT = new Date("2025-06-01T00:00:00.000Z")

function isDedicatedTestDatabase(): boolean {
  try {
    const name = new URL(process.env.DATABASE_URL ?? "").pathname.replace(/^\//, "")
    return /test/i.test(name)
  } catch {
    return false
  }
}

async function databaseReachable(): Promise<boolean> {
  try {
    const { db } = await import("#db")
    await db().execute(sql`SELECT 1`)
    return true
  } catch {
    return false
  }
}

const available = isDedicatedTestDatabase() && (await databaseReachable())

if (!available) {
  console.warn(
    "[config-etag.integration] skipped — only runs against a dedicated database whose name contains 'test' (set DATABASE_URL accordingly)",
  )
}

async function seedTenantFixture(): Promise<void> {
  const { db } = await import("#db")
  const {
    tenantTable,
    userTable,
    roleTable,
    integrationAccessKeyTable,
    gatewayMcpToolAllowlistTable,
    roleSubjectAssignmentTable,
  } = await import("#schema")

  await db().delete(tenantTable).where(eq(tenantTable.id, TENANT_ID))
  await db()
    .insert(tenantTable)
    .values({
      id: TENANT_ID,
      name: "Config ETag Integration Tenant",
      slug: `config-etag-integration-${TENANT_ID}`,
      entraDirectoryId: TENANT_ID,
      idpDirectoryId: TENANT_ID,
      auditSigningKeyEnc: await testAuditSigningKeyEnc(),
    })
  await db().insert(userTable).values({
    id: USER_ID,
    tenantId: TENANT_ID,
    entraObjectId: USER_ID,
    idpUserId: `local:config-etag-integration@ellmgate.invalid`,
    email: "config-etag-integration@ellmgate.invalid",
    displayName: "Config ETag Integration",
    authSource: "local",
    enabled: true,
  })
  await db().insert(roleTable).values({
    id: ROLE_ID,
    tenantId: TENANT_ID,
    name: "config-etag-integration-role",
  })
  await db()
    .insert(integrationAccessKeyTable)
    .values({
      id: KEY_ID,
      tenantId: TENANT_ID,
      actingUserId: USER_ID,
      tokenHash: `config-etag-integration-${KEY_ID}`,
      label: "Config ETag Integration Key",
      createdBy: USER_ID,
    })

  await db()
    .insert(gatewayMcpToolAllowlistTable)
    .values([
      {
        id: OLDER_GRANT_ID,
        tenantId: TENANT_ID,
        integrationAccessKeyId: KEY_ID,
        capabilityKind: "mcp_tool",
        capabilityNameNormalised: "github__create_issue",
      },
      {
        id: NEWER_GRANT_ID,
        tenantId: TENANT_ID,
        integrationAccessKeyId: KEY_ID,
        capabilityKind: "mcp_tool",
        capabilityNameNormalised: "github__delete_repo",
      },
    ])
  await db()
    .update(gatewayMcpToolAllowlistTable)
    .set({ updatedAt: OLDER_AT, createdAt: OLDER_AT })
    .where(eq(gatewayMcpToolAllowlistTable.id, OLDER_GRANT_ID))
  await db()
    .update(gatewayMcpToolAllowlistTable)
    .set({ updatedAt: NEWER_AT, createdAt: NEWER_AT })
    .where(eq(gatewayMcpToolAllowlistTable.id, NEWER_GRANT_ID))

  await db()
    .insert(roleSubjectAssignmentTable)
    .values([
      {
        id: OLDER_ASSIGNMENT_ID,
        tenantId: TENANT_ID,
        roleId: ROLE_ID,
        subjectId: "local:revoked-subject@ellmgate.invalid",
        source: "manual",
        assignedBy: "integration-test",
        reason: "older assignment",
      },
      {
        id: NEWER_ASSIGNMENT_ID,
        tenantId: TENANT_ID,
        roleId: ROLE_ID,
        subjectId: "local:retained-subject@ellmgate.invalid",
        source: "manual",
        assignedBy: "integration-test",
        reason: "newer assignment",
      },
    ])
  await db()
    .update(roleSubjectAssignmentTable)
    .set({ updatedAt: OLDER_AT, createdAt: OLDER_AT })
    .where(eq(roleSubjectAssignmentTable.id, OLDER_ASSIGNMENT_ID))
  await db()
    .update(roleSubjectAssignmentTable)
    .set({ updatedAt: NEWER_AT, createdAt: NEWER_AT })
    .where(eq(roleSubjectAssignmentTable.id, NEWER_ASSIGNMENT_ID))
}

async function newestTimestampAcrossPolicyTables(): Promise<number> {
  const { db } = await import("#db")
  const rows = await db().execute(sql`
    SELECT GREATEST(
      COALESCE((SELECT max(updated_at) FROM gateway_mcp_tool_allowlist WHERE tenant_id = ${TENANT_ID}), 'epoch'),
      COALESCE((SELECT max(updated_at) FROM role_subject_assignment WHERE tenant_id = ${TENANT_ID}), 'epoch')
    ) AS newest
  `)
  const first = Array.isArray(rows) ? (rows[0] as { newest: Date | string } | undefined) : undefined
  return first ? new Date(first.newest).getTime() : 0
}

describe.skipIf(!available)("agent config ETag — deletion and membership observability (real Postgres)", () => {
  beforeEach(async () => {
    await seedTenantFixture()
  })

  afterAll(async () => {
    if (!available) return
    const { db } = await import("#db")
    const { tenantTable } = await import("#schema")
    await db().delete(tenantTable).where(eq(tenantTable.id, TENANT_ID))
  })

  test("config_etag_changes_when_a_grant_row_is_deleted", async () => {
    const { computeConfigETag } = await import("./config-etag")
    const { db } = await import("#db")
    const { gatewayMcpToolAllowlistTable } = await import("#schema")

    const before = await computeConfigETag(TENANT_ID)
    const newestBefore = await newestTimestampAcrossPolicyTables()

    await db().delete(gatewayMcpToolAllowlistTable).where(eq(gatewayMcpToolAllowlistTable.id, OLDER_GRANT_ID))

    const after = await computeConfigETag(TENANT_ID)
    const newestAfter = await newestTimestampAcrossPolicyTables()

    expect(newestAfter).toBe(newestBefore)
    expect(after).not.toBe(before)
  })

  test("config_etag_principal_digest_changes_when_a_grant_row_is_deleted", async () => {
    const { computeConfigPrincipalDigest } = await import("./config-etag")
    const { db } = await import("#db")
    const { gatewayMcpToolAllowlistTable } = await import("#schema")

    const before = await computeConfigPrincipalDigest(TENANT_ID)

    await db().delete(gatewayMcpToolAllowlistTable).where(eq(gatewayMcpToolAllowlistTable.id, OLDER_GRANT_ID))

    const after = await computeConfigPrincipalDigest(TENANT_ID)

    expect(after).not.toBe(before)
  })

  test("config_etag_changes_when_a_grant_is_revoked_in_place", async () => {
    const { computeConfigETag } = await import("./config-etag")
    const { db } = await import("#db")
    const { gatewayMcpToolAllowlistTable } = await import("#schema")

    const before = await computeConfigETag(TENANT_ID)

    await db()
      .update(gatewayMcpToolAllowlistTable)
      .set({ isAllowed: false, updatedAt: OLDER_AT })
      .where(eq(gatewayMcpToolAllowlistTable.id, OLDER_GRANT_ID))

    const after = await computeConfigETag(TENANT_ID)

    expect(after).not.toBe(before)
  })

  test("config_etag_changes_when_role_membership_changes", async () => {
    const { computeConfigETag } = await import("./config-etag")
    const { db } = await import("#db")
    const { roleSubjectAssignmentTable } = await import("#schema")

    const before = await computeConfigETag(TENANT_ID)

    await db()
      .update(roleSubjectAssignmentTable)
      .set({ subjectId: "local:moved-subject@ellmgate.invalid", updatedAt: OLDER_AT })
      .where(eq(roleSubjectAssignmentTable.id, OLDER_ASSIGNMENT_ID))

    const after = await computeConfigETag(TENANT_ID)

    expect(after).not.toBe(before)
  })

  test("config_etag_changes_when_the_older_role_membership_row_is_deleted", async () => {
    const { computeConfigETag } = await import("./config-etag")
    const { db } = await import("#db")
    const { roleSubjectAssignmentTable } = await import("#schema")

    const before = await computeConfigETag(TENANT_ID)
    const newestBefore = await newestTimestampAcrossPolicyTables()

    await db().delete(roleSubjectAssignmentTable).where(eq(roleSubjectAssignmentTable.id, OLDER_ASSIGNMENT_ID))

    const after = await computeConfigETag(TENANT_ID)
    const newestAfter = await newestTimestampAcrossPolicyTables()

    expect(newestAfter).toBe(newestBefore)
    expect(after).not.toBe(before)
  })

  test("config_etag_changes_when_a_membership_is_revoked_by_status", async () => {
    const { computeConfigETag } = await import("./config-etag")
    const { db } = await import("#db")
    const { roleSubjectAssignmentTable } = await import("#schema")

    const before = await computeConfigETag(TENANT_ID)

    await db()
      .update(roleSubjectAssignmentTable)
      .set({ status: "revoked", updatedAt: OLDER_AT })
      .where(eq(roleSubjectAssignmentTable.id, OLDER_ASSIGNMENT_ID))

    const after = await computeConfigETag(TENANT_ID)

    expect(after).not.toBe(before)
  })

  test("config_etag_changes_when_a_sandbox_policy_is_created_changed_and_deleted", async () => {
    const { computeConfigETag } = await import("./config-etag")
    const { db } = await import("#db")
    const { sandboxPolicyTable } = await import("#schema")

    const empty = await computeConfigETag(TENANT_ID)
    const [created] = await db()
      .insert(sandboxPolicyTable)
      .values({ tenantId: TENANT_ID, scope: "group", scopeId: ROLE_ID, mode: "strict", allowPaths: ["/repo"] })
      .returning({ id: sandboxPolicyTable.id, updatedAt: sandboxPolicyTable.updatedAt })
    const afterCreate = await computeConfigETag(TENANT_ID)

    await db()
      .update(sandboxPolicyTable)
      .set({ mode: "workspace", updatedAt: created.updatedAt })
      .where(eq(sandboxPolicyTable.id, created.id))
    const afterChange = await computeConfigETag(TENANT_ID)

    await db().delete(sandboxPolicyTable).where(eq(sandboxPolicyTable.id, created.id))
    const afterDelete = await computeConfigETag(TENANT_ID)

    expect(afterCreate).not.toBe(empty)
    expect(afterChange).not.toBe(afterCreate)
    expect(afterDelete).not.toBe(afterChange)
    expect(afterDelete).toBe(empty)
  })

  test("config_etag_is_stable_when_nothing_changes", async () => {
    const { computeConfigETag } = await import("./config-etag")

    const first = await computeConfigETag(TENANT_ID)
    const second = await computeConfigETag(TENANT_ID)

    expect(second).toBe(first)
  })

  test("tenant_policy_revision_bumps_on_grant_delete", async () => {
    const { db } = await import("#db")
    const { tenantTable, gatewayMcpToolAllowlistTable } = await import("#schema")

    const [before] = await db()
      .select({ policyRevision: tenantTable.policyRevision })
      .from(tenantTable)
      .where(eq(tenantTable.id, TENANT_ID))

    await db().delete(gatewayMcpToolAllowlistTable).where(eq(gatewayMcpToolAllowlistTable.id, OLDER_GRANT_ID))

    const [after] = await db()
      .select({ policyRevision: tenantTable.policyRevision })
      .from(tenantTable)
      .where(eq(tenantTable.id, TENANT_ID))

    expect(Number(after.policyRevision)).toBeGreaterThan(Number(before.policyRevision))
  })

  test("tenant_policy_revision_bumps_on_role_membership_insert_update_and_delete", async () => {
    const { db } = await import("#db")
    const { tenantTable, roleSubjectAssignmentTable } = await import("#schema")

    const readRevision = async (): Promise<number> => {
      const [row] = await db()
        .select({ policyRevision: tenantTable.policyRevision })
        .from(tenantTable)
        .where(eq(tenantTable.id, TENANT_ID))
      return Number(row.policyRevision)
    }

    const start = await readRevision()

    await db().insert(roleSubjectAssignmentTable).values({
      tenantId: TENANT_ID,
      roleId: ROLE_ID,
      subjectId: "local:third-subject@ellmgate.invalid",
      source: "manual",
      assignedBy: "integration-test",
      reason: "third assignment",
    })
    const afterInsert = await readRevision()

    await db()
      .update(roleSubjectAssignmentTable)
      .set({ status: "revoked" })
      .where(
        and(
          eq(roleSubjectAssignmentTable.tenantId, TENANT_ID),
          eq(roleSubjectAssignmentTable.subjectId, "local:third-subject@ellmgate.invalid"),
        ),
      )
    const afterUpdate = await readRevision()

    await db()
      .delete(roleSubjectAssignmentTable)
      .where(
        and(
          eq(roleSubjectAssignmentTable.tenantId, TENANT_ID),
          eq(roleSubjectAssignmentTable.subjectId, "local:third-subject@ellmgate.invalid"),
        ),
      )
    const afterDelete = await readRevision()

    expect(afterInsert).toBeGreaterThan(start)
    expect(afterUpdate).toBeGreaterThan(afterInsert)
    expect(afterDelete).toBeGreaterThan(afterUpdate)
  })
})
