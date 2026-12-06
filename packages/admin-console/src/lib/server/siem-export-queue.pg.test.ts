import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import postgres from "postgres"
import { SiemRecordV1 } from "@vindcom/platform-core/schemas/siem-record"
import { deliverSiemBatch, siemExportHealth } from "./siem-export-queue"
import { purgeTarget } from "./observability-retention"
import { parseMigrationStatements, runMigrations } from "../../../scripts/run-migrations"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { createScratchDir, removeScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { MIGRATION_CHAIN_TIMEOUT_MS } from "./pg-test-timeouts.test-fixture"

const databaseUrl = process.env.OBSERVABILITY_TEST_DATABASE_URL
const tenantId = crypto.randomUUID()
const tenantSlug = `siem-test-${tenantId.slice(0, 8)}`
const webhookUrl = "https://collector.example/siem"
const migrationName = "0213_siem_delivery"

describe.skipIf(!databaseUrl)("durable SIEM delivery on throwaway PostgreSQL", () => {
  let connection: postgres.Sql
  let displacedDeployment: string[] = []
  beforeAll(async () => {
    const url = new URL(databaseUrl!)
    if (!url.pathname.includes("test") || !["localhost", "127.0.0.1"].includes(url.hostname))
      throw new Error("Throwaway local database required")
    connection = postgres(databaseUrl!, { max: 4, onnotice: () => {} })
    const displaced =
      await connection`UPDATE tenant SET is_deployment_tenant = false WHERE is_deployment_tenant RETURNING id::text AS id`
    displacedDeployment = displaced.map((row) => String(row.id))
    await connection`INSERT INTO tenant(id,name,slug,entra_directory_id,idp_directory_id,is_deployment_tenant,audit_signing_key_enc)
      VALUES (${tenantId},'SIEM',${tenantSlug},${tenantId},${tenantId},true,${await testAuditSigningKeyEnc()})`
    await connection`INSERT INTO security_config(tenant_id,siem_export_enabled,siem_export_webhook_url,allow_operational_log_export)
      VALUES (${tenantId},true,${webhookUrl},true)`
  })
  afterAll(async () => {
    if (connection) {
      await connection`DELETE FROM application_log WHERE tenant_id = ${tenantId}`
      await connection`DELETE FROM siem_export_ack WHERE tenant_id = ${tenantId}`
      await connection`DELETE FROM siem_export_state WHERE tenant_id = ${tenantId}`
      await connection`DELETE FROM security_config WHERE tenant_id = ${tenantId}`
      await connection`UPDATE tenant SET is_deployment_tenant = false WHERE id = ${tenantId}`
      await connection`DELETE FROM tenant WHERE id = ${tenantId}`.catch(() => undefined)
      for (const id of displacedDeployment) {
        await connection`UPDATE tenant SET is_deployment_tenant = true WHERE id = ${id}`
      }
    }
    await connection?.end()
  })

  test(
    "normal migration resumes partial installation and preserves existing source data",
    async () => {
      await connection`INSERT INTO application_log(tenant_id,service_name,level,message,timestamp) VALUES (${tenantId},'gateway','info','pre-upgrade',now())`
      const scratch = await createScratchDir("ellmgate-siem-migration")
      const directory = scratch.path
      try {
        const path = join(import.meta.dir, "../../../migrations")
        await connection.unsafe(await readFile(join(path, `rollback/${migrationName}.down.sql`), "utf8"))
        const source = await readFile(join(path, `${migrationName}.sql`), "utf8")
        await writeFile(join(directory, `${migrationName}.sql`), source)
        await connection.unsafe(parseMigrationStatements(source)[0]!)
        const installed = await runMigrations(connection, {
          migrationsDir: directory,
          ensurePgvector: false,
        })
        expect(installed.pendingApplied).toEqual([migrationName])
        await runMigrations(connection, {
          migrationsDir: directory,
          ensurePgvector: false,
        })
        expect(await connection`SELECT name FROM __migrations WHERE name = ${migrationName}`).toHaveLength(1)
        expect(await connection`SELECT id FROM application_log WHERE tenant_id = ${tenantId}`).toHaveLength(1)
      } finally {
        await removeScratchDir(scratch)
      }
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )

  test("failure retains pending records, restart drains more than 5000, and late rows remain eligible", async () => {
    await connection`INSERT INTO application_log(tenant_id,service_name,level,message,timestamp)
      SELECT ${tenantId},'gateway','info','backlog-' || n, now() FROM generate_series(1, 5101) n`
    await connection`INSERT INTO application_log(tenant_id,service_name,level,message,timestamp)
      VALUES (${tenantId},'gateway','info','first failure expires',now() - interval '400 days')`
    const config = { tenantId, webhookUrl, signingSecret: "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw", includeLogs: true }
    await expect(
      deliverSiemBatch(config, async () => {
        throw new Error("collector unavailable")
      }),
    ).rejects.toThrow("collector unavailable")
    expect(await connection`SELECT * FROM siem_export_ack WHERE tenant_id = ${tenantId}`).toHaveLength(0)
    expect(await siemExportHealth(tenantId)).toMatchObject({ pending: 5103, retentionLost: 0 })
    expect(
      await purgeTarget({ table: "application_log", tenantId, before: new Date(Date.now() - 365 * 86_400_000) }),
    ).toMatchObject({ deleted: 1 })
    expect(await siemExportHealth(tenantId)).toMatchObject({ pending: 5102, retentionLost: 1 })
    const delivered = new Set<string>()
    for (let page = 0; page < 60; page += 1) {
      const result = await deliverSiemBatch(config, async ({ payload, signingSecret }) => {
        expect(signingSecret).toBe(config.signingSecret)
        expect(Buffer.byteLength(payload)).toBeLessThanOrEqual(512 * 1024)
        expect(payload.endsWith("\n")).toBe(true)
        for (const line of payload.split("\n").slice(0, -1)) {
          const record = SiemRecordV1.parse(JSON.parse(line))
          expect(delivered.has(record.id)).toBe(false)
          delivered.add(record.id)
        }
        return "siem_batch"
      })
      if (!result.pending) break
    }
    expect(delivered.size).toBe(5102)
    expect(await siemExportHealth(tenantId)).toMatchObject({ pending: 0, retentionLost: 1 })
    const late = crypto.randomUUID()
    await connection`INSERT INTO application_log(id,tenant_id,service_name,level,message,timestamp,created_at)
      VALUES (${late},${tenantId},'gateway','info','late arrival',now() - interval '2 days',now() - interval '2 days')`
    const results = await Promise.all([
      deliverSiemBatch(config, async ({ payload }) => {
        expect(payload).toContain(late)
        return "siem_batch"
      }),
      deliverSiemBatch(config, async ({ payload }) => {
        expect(payload).toContain(late)
        return "siem_batch"
      }),
    ])
    expect(results.reduce((sum, result) => sum + result.delivered, 0)).toBe(1)
    expect(await connection`SELECT * FROM siem_export_ack WHERE log_id = ${late}`).toHaveLength(1)
    expect(await siemExportHealth(tenantId)).toMatchObject({ pending: 0, retentionLost: 1 })
  }, 30_000)
})
