import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomBytes, randomUUID } from "node:crypto"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "../scratch-postgres.test-fixture"
import { MIGRATION_CHAIN_TIMEOUT_MS, SCRATCH_TEARDOWN_TIMEOUT_MS } from "../pg-test-timeouts.test-fixture"

const TENANT = randomUUID()
const FOREIGN_TENANT = randomUUID()
const SECURITY_ADMIN = randomUUID()
const VIEWER = randomUUID()
const SUSPENDED = randomUUID()
const FOREIGN_ADMIN = randomUUID()

const available = await scratchPostgresAvailable()
if (!available) {
  console.warn("[security-recipients.postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")
}

describe.skipIf(!available)("security recipients against real PostgreSQL", () => {
  let scratch: ScratchDatabase | undefined
  let recipients: typeof import("./security-recipients")

  async function seedTenant(id: string): Promise<void> {
    const slug = `recipients-${randomBytes(3).toString("hex")}`
    await scratch!.sql`
      INSERT INTO tenant (id, name, slug, entra_directory_id, idp_directory_id, audit_signing_key_enc)
      VALUES (${id}, ${slug}, ${slug}, ${randomUUID()}, ${randomUUID()}, ${await testAuditSigningKeyEnc()})
    `
    await scratch!.sql`
      INSERT INTO role (tenant_id, name, idp_group_ids, permissions)
      VALUES (${id}, 'Security', ${scratch!.sql.json(["sec-team"])}, ${scratch!.sql.json({ console_access: true, manage_security: true })})
    `
    await scratch!.sql`
      INSERT INTO role (tenant_id, name, idp_group_ids, permissions)
      VALUES (${id}, 'Readers', ${scratch!.sql.json(["readers"])}, ${scratch!.sql.json({ console_access: true, view_configuration: true })})
    `
  }

  async function seedUser(tenantId: string, id: string, groups: string[], suspended = false): Promise<void> {
    await scratch!.sql`
      INSERT INTO "user" (id, tenant_id, entra_object_id, idp_user_id, email, display_name, idp_groups_snapshot, suspended_at)
      VALUES (${id}, ${tenantId}, ${id}, ${`sub-${id}`}, ${`${id.slice(0, 8)}@corp.example`}, ${`User ${id.slice(0, 8)}`},
              ${scratch!.sql.json(groups)}, ${suspended ? new Date() : null})
    `
  }

  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("security_recipients"), () => true)
    await scratch.migrate()
    await seedTenant(TENANT)
    await seedTenant(FOREIGN_TENANT)
    await seedUser(TENANT, SECURITY_ADMIN, ["sec-team"])
    await seedUser(TENANT, VIEWER, ["readers"])
    await seedUser(TENANT, SUSPENDED, ["sec-team"], true)
    await seedUser(FOREIGN_TENANT, FOREIGN_ADMIN, ["sec-team"])
    process.env.DATABASE_URL = scratch.url
    recipients = await import("./security-recipients")
  }, MIGRATION_CHAIN_TIMEOUT_MS)

  afterAll(async () => {
    await scratch?.drop()
  }, SCRATCH_TEARDOWN_TIMEOUT_MS)

  test("lists this tenant's unsuspended manage_security holders and resolves only their addresses", async () => {
    expect((await recipients.loadSecurityRecipients(TENANT)).map((recipient) => recipient.id)).toEqual([SECURITY_ADMIN])
    expect(
      await recipients.securityRecipientAddresses(TENANT, [SECURITY_ADMIN, VIEWER, SUSPENDED, FOREIGN_ADMIN]),
    ).toEqual([`${SECURITY_ADMIN.slice(0, 8)}@corp.example`])
    expect(await recipients.securityRecipientAddresses(FOREIGN_TENANT, [SECURITY_ADMIN])).toEqual([])
  })
})
