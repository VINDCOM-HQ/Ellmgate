import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { createHash } from "node:crypto"
import postgres from "postgres"
import { parseMigrationStatements, runMigrations } from "./run-migrations"
import {
  catchUpMetricRollups,
  queryGatewayChatHealth,
  rollupMetricSamplesForDate,
  pruneMetricSamples,
} from "../src/lib/server/metric-rollup"
import { purgeTarget } from "../src/lib/server/observability-retention"
import { siemExportHealth } from "../src/lib/server/siem-export-queue"
import { MIGRATION_CHAIN_TIMEOUT_MS } from "../src/lib/server/pg-test-timeouts.test-fixture"

const URL = process.env.OBSERVABILITY_TEST_DATABASE_URL
const TENANT = crypto.randomUUID()
const FOREIGN = crypto.randomUUID()
const OWNED_TABLES = [
  "gateway_budget_reservation",
  "integration_access_key",
  "token_limit_reservation",
  "token_usage_daily",
  "token_usage_event",
  "metric_sample",
  "metric_daily",
  "trace_span",
  "application_log",
  "user",
] as const
const ROLE = `telemetry_test_${crypto.randomUUID().replaceAll("-", "")}`
const MIGRATIONS = join(import.meta.dir, "../migrations")
const DAY = 86_400_000

describe.skipIf(!URL)("telemetry isolation and restart-safe migration (real PostgreSQL)", () => {
  let connection: ReturnType<typeof postgres>
  let displacedDeployment: string[] = []
  beforeAll(async () => {
    const parsed = new globalThis.URL(URL!)
    if (!parsed.pathname.includes("test") || !["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname))
      throw new Error("Throwaway local test database required")
    connection = postgres(URL!, { max: 4, onnotice: () => {} })
    const displaced =
      await connection`UPDATE tenant SET is_deployment_tenant = false WHERE is_deployment_tenant RETURNING id::text AS id`
    displacedDeployment = displaced.map((row) => String(row.id))
    for (const id of [TENANT, FOREIGN]) {
      await connection`INSERT INTO tenant(id, name, slug, entra_directory_id, idp_directory_id, is_deployment_tenant, audit_signing_key_enc)
        VALUES (${id}, ${id}, ${id}, ${id}, ${id}, ${id === TENANT}, ${await testAuditSigningKeyEnc()}) ON CONFLICT(id) DO UPDATE SET is_deployment_tenant = EXCLUDED.is_deployment_tenant`
    }
    await connection.unsafe(`CREATE ROLE ${ROLE} NOLOGIN NOSUPERUSER NOBYPASSRLS`)
    await connection.unsafe(`GRANT USAGE ON SCHEMA public TO ${ROLE}`)
    await connection.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${ROLE}`)
  })
  afterAll(async () => {
    if (connection) {
      for (const table of OWNED_TABLES) {
        await connection`DELETE FROM ${connection(table)} WHERE tenant_id IN (${TENANT}, ${FOREIGN})`
      }
      await connection`UPDATE tenant SET is_deployment_tenant = false WHERE id IN (${TENANT}, ${FOREIGN})`
      await connection`DELETE FROM tenant WHERE id IN (${TENANT}, ${FOREIGN})`.catch(() => undefined)
      for (const id of displacedDeployment) {
        await connection`UPDATE tenant SET is_deployment_tenant = true WHERE id = ${id}`
      }
      await connection.unsafe(`DROP OWNED BY ${ROLE}`)
      await connection.unsafe(`DROP ROLE ${ROLE}`)
      await connection.end()
    }
  })

  test("clean installation enables and forces the complete telemetry table policy set", async () => {
    const names = [
      "token_usage_event",
      "token_usage_daily",
      "gateway_request_log",
      "gateway_usage_rollup",
      "application_log",
      "trace_span",
      "metric_sample",
      "metric_daily",
      "observability_retention",
      "token_limit_reservation",
      "gateway_budget_reservation",
    ]
    const rows =
      await connection`SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname IN ${connection(names)}`
    expect(rows).toHaveLength(names.length)
    expect(rows.every((row) => row.relrowsecurity && row.relforcerowsecurity)).toBe(true)
  })

  test("ordinary role cannot select or write foreign telemetry even with bypass or a foreign app scope", async () => {
    await connection`CREATE POLICY metric_sample_legacy_permissive ON metric_sample FOR ALL USING (true) WITH CHECK (true)`
    await connection`DELETE FROM metric_sample`
    for (const tenant of [TENANT, FOREIGN, null]) {
      await connection`INSERT INTO metric_sample(tenant_id,service_name,metric_name,value,timestamp) VALUES (${tenant},'gateway','isolation_test',1,now())`
    }
    await connection.begin(async (tx) => {
      await tx.unsafe(`SET LOCAL ROLE ${ROLE}`)
      expect(await tx`SELECT tenant_id FROM metric_sample`).toEqual([{ tenant_id: TENANT }])
      await tx`SELECT set_config('app.rls_bypass','true',true)`
      expect(await tx`SELECT tenant_id FROM metric_sample`).toEqual([{ tenant_id: TENANT }])
      await tx`SELECT set_config('app.tenant_id',${FOREIGN},true)`
      expect(await tx`SELECT tenant_id FROM metric_sample`).toHaveLength(0)
      await tx`SELECT set_config('app.telemetry_system','on',true)`
      expect(await tx`SELECT tenant_id FROM metric_sample`).toEqual([{ tenant_id: null }])
    })
    await expect(
      connection.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL ROLE ${ROLE}`)
        await tx`INSERT INTO metric_sample(tenant_id,service_name,metric_name,value,timestamp) VALUES (${FOREIGN},'gateway','denied',1,now())`
      }),
    ).rejects.toMatchObject({ code: "42501" })
    await connection`DROP POLICY metric_sample_legacy_permissive ON metric_sample`
  })

  test("usage ledgers and quota reservations deny foreign rows under legacy bypass", async () => {
    for (const tenant of [TENANT, FOREIGN]) {
      await connection`INSERT INTO "user"(id,tenant_id,entra_object_id,idp_user_id,email,display_name)
        VALUES (${tenant},${tenant},${tenant},${tenant},${`${tenant}@example.invalid`},'RLS test')`
      await connection`INSERT INTO token_usage_event(tenant_id,user_id,model,provider,event_time)
        VALUES (${tenant},${tenant},'rls-test','test',now())`
      await connection`INSERT INTO token_usage_daily(tenant_id,user_id,date,model,provider)
        VALUES (${tenant},${tenant},CURRENT_DATE,'rls-test','test')`
      await connection`INSERT INTO token_limit_reservation(tenant_id,user_id,idempotency_key,provider,model,reserved_input_tokens,reserved_output_tokens)
        VALUES (${tenant},${tenant},${crypto.randomUUID()},'test','rls-test',1,1)`
      await connection`INSERT INTO integration_access_key(id,tenant_id,acting_user_id,token_hash,label,created_by)
        VALUES (${tenant},${tenant},${tenant},${tenant},'RLS fixture',${tenant})`
      await connection`INSERT INTO gateway_budget_reservation(tenant_id,integration_access_key_id,idempotency_key,provider,model)
        VALUES (${tenant},${tenant},${crypto.randomUUID()},'test','rls-test')`
    }
    for (const table of [
      "token_usage_event",
      "token_usage_daily",
      "token_limit_reservation",
      "gateway_budget_reservation",
    ]) {
      await connection.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL ROLE ${ROLE}`)
        await tx`SELECT set_config('app.rls_bypass','true',true)`
        expect(await tx.unsafe(`SELECT tenant_id FROM ${table} WHERE model = 'rls-test'`)).toEqual([
          { tenant_id: TENANT },
        ])
        await tx`SELECT set_config('app.tenant_id',${FOREIGN},true)`
        expect(await tx.unsafe(`SELECT tenant_id FROM ${table} WHERE model = 'rls-test'`)).toHaveLength(0)
      })
    }
  })

  test(
    "upgrade keeps existing data, deduplicates identities and resumes after untracked partial application",
    async () => {
      const reversed = ["0213_siem_delivery", "0212_usage_accounting_reservations", "0211_telemetry_integrity"]
      for (const name of reversed) {
        const down = await readFile(join(MIGRATIONS, `rollback/${name}.down.sql`), "utf8")
        for (const statement of parseMigrationStatements(down)) await connection.unsafe(statement)
        await connection`DELETE FROM __migrations WHERE name = ${name}`
      }
      await connection`INSERT INTO trace_span(tenant_id,trace_id,span_id,name,start_time) VALUES
      (${TENANT},'upgrade-trace','upgrade-span','request',now()), (${TENANT},'upgrade-trace','upgrade-span','request',now())`
      await connection`INSERT INTO metric_daily(tenant_id,service_name,metric_name,labels,value,date,created_at) VALUES
      (${TENANT},'gateway','upgrade_metric','{}',3,'2026-01-01','2026-01-02T00:00:00Z'), (${TENANT},'gateway','upgrade_metric','{}',4,'2026-01-01','2026-01-02T01:00:00Z')`
      await connection`INSERT INTO metric_sample(tenant_id,service_name,metric_name,labels,value,timestamp,created_at) VALUES
      (${TENANT},'gateway','upgrade_metric','{}',4,'2026-01-01T12:00:00Z','2026-01-01T12:00:00Z'),
      (${TENANT},'gateway','upgrade_metric','{}',2,'2026-01-01T13:00:00Z','2026-01-02T02:00:00Z'),
      (${TENANT},'gateway','upgrade_unrepresented','{}',7,'2026-01-01T12:00:00Z','2026-01-01T12:00:00Z')`
      const migration = await readFile(join(MIGRATIONS, "0211_telemetry_integrity.sql"), "utf8")
      for (const statement of parseMigrationStatements(migration).slice(0, 4)) await connection.unsafe(statement)
      const result = await runMigrations(connection, { migrationsDir: MIGRATIONS })
      expect(result.pendingApplied).toContain("0211_telemetry_integrity")
      expect(result.pendingApplied).toContain("0212_usage_accounting_reservations")
      expect(result.pendingApplied).toContain("0213_siem_delivery")
      expect(await connection`SELECT id FROM trace_span WHERE trace_id='upgrade-trace'`).toHaveLength(1)
      expect(await connection`SELECT value FROM metric_daily WHERE metric_name='upgrade_metric'`).toEqual([
        { value: 4 },
      ])
      expect(
        await connection`SELECT value, rolled_up_at IS NOT NULL AS rolled FROM metric_sample WHERE metric_name='upgrade_metric' ORDER BY value`,
      ).toEqual([
        { value: 2, rolled: false },
        { value: 4, rolled: true },
      ])
      expect(
        await connection`SELECT rolled_up_at FROM metric_sample WHERE metric_name='upgrade_unrepresented'`,
      ).toEqual([{ rolled_up_at: null }])
      await rollupMetricSamplesForDate(new Date("2026-01-01T00:00:00Z"))
      expect(await connection`SELECT value FROM metric_daily WHERE metric_name='upgrade_metric'`).toEqual([
        { value: 6 },
      ])
      const again = await runMigrations(connection, { migrationsDir: MIGRATIONS })
      expect(again.pendingApplied).toEqual([])
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )

  test("concurrent rollups, catch-up, late arrivals and recent raw data preserve scoped outcome totals", async () => {
    await connection`DELETE FROM metric_sample`
    await connection`DELETE FROM metric_daily`
    await connection`DELETE FROM metric_rollup_checkpoint`
    const now = new Date()
    const yesterday = new Date(now.getTime() - DAY)
    const missed = new Date(now.getTime() - 3 * DAY)
    const labels = { outcome: "success", department: "dept-a" }
    await connection`INSERT INTO metric_sample(tenant_id,service_name,metric_name,labels,value,timestamp,created_at) VALUES
      (${TENANT},'gateway','gateway_chat_total',${connection.json(labels)},2,${yesterday.toISOString()},${yesterday.toISOString()}),
      (${TENANT},'gateway','gateway_chat_total','{"outcome":"cancelled","department":"dept-a"}',3,${missed.toISOString()},${missed.toISOString()}),
      (${TENANT},'gateway','gateway_chat_total','{"outcome":"error","department":"dept-b"}',8,${yesterday.toISOString()},${yesterday.toISOString()}),
      (${TENANT},'gateway','gateway_chat_total','{"outcome":"quota_exceeded","department":"dept-a"}',1,${new Date(now.getTime() - 1000).toISOString()},${new Date(now.getTime() - 1000).toISOString()})`
    await Promise.all([rollupMetricSamplesForDate(yesterday), rollupMetricSamplesForDate(yesterday)])
    const daily = await connection`SELECT sum(value)::float8 AS total FROM metric_daily`
    expect(daily[0]?.total).toBe(10)
    await catchUpMetricRollups(now)
    const from = new Date(now.getTime() - 4 * DAY)
    from.setUTCHours(0, 0, 0, 0)
    expect(await queryGatewayChatHealth(TENANT, from, now, ["dept-a"])).toMatchObject({
      total: 6,
      success: 2,
      cancelled: 3,
      quotaExceeded: 1,
      errors: 0,
    })
    await connection`INSERT INTO metric_sample(tenant_id,service_name,metric_name,labels,value,timestamp) VALUES
      (${TENANT},'gateway','gateway_chat_total','{"outcome":"error","department":"dept-a"}',1,${yesterday.toISOString()})`
    expect(await queryGatewayChatHealth(TENANT, from, new Date(), ["dept-a"])).toMatchObject({ total: 7, errors: 1 })
    await catchUpMetricRollups()
    await pruneMetricSamples(1)
    expect(await queryGatewayChatHealth(TENANT, from, new Date(), ["dept-a"])).toMatchObject({ total: 7, errors: 1 })
    await connection`INSERT INTO metric_sample(tenant_id,service_name,metric_name,labels,value,timestamp) VALUES
      (${TENANT},'gateway','gateway_chat_total','{"outcome":"success","department":"dept-a"}',5,${missed.toISOString()})`
    await catchUpMetricRollups()
    expect(await queryGatewayChatHealth(TENANT, from, new Date(), ["dept-a"])).toMatchObject({
      total: 12,
      success: 7,
      cancelled: 3,
      errors: 1,
    })
    await catchUpMetricRollups()
    expect(await queryGatewayChatHealth(TENANT, from, new Date(), ["dept-a"])).toMatchObject({ total: 12 })
    expect(await queryGatewayChatHealth(TENANT, from, new Date(), [])).toMatchObject({ total: 0 })
  })

  test.each(["application_log", "audit_trail"] as const)(
    "%s retention records undelivered loss exactly once and excludes acknowledged rows",
    async (table) => {
      const expired = new Date(Date.now() - 400 * DAY).toISOString()
      const first = crypto.randomUUID()
      const second = crypto.randomUUID()
      const webhookUrl = `https://collector.example/${table}-loss-test`
      const destination = createHash("sha256").update(webhookUrl).digest("hex")
      const disabledDestination = `${table}-audit-only`
      await connection`INSERT INTO security_config(tenant_id,siem_export_enabled,siem_export_webhook_url,allow_operational_log_export)
      VALUES (${TENANT},true,${webhookUrl},true) ON CONFLICT(tenant_id) DO UPDATE SET
      siem_export_enabled=true,siem_export_webhook_url=EXCLUDED.siem_export_webhook_url,allow_operational_log_export=true`
      await connection`INSERT INTO siem_export_state(tenant_id,destination,include_logs) VALUES
      (${TENANT},${destination},true), (${TENANT},${disabledDestination},false)`
      if (table === "application_log") {
        await connection`INSERT INTO application_log(id,tenant_id,service_name,level,message,timestamp) VALUES
        (${first},${TENANT},'test','info','acknowledged',${expired}), (${second},${TENANT},'test','info','pending',${expired})`
        await connection`INSERT INTO siem_export_ack(tenant_id,destination,log_id) VALUES (${TENANT},${destination},${first})`
      } else {
        await connection`INSERT INTO audit_trail(id,tenant_id,actor_id,action,resource,created_at) VALUES
        (${first},${TENANT},${TENANT},'test','test',${expired}), (${second},${TENANT},${TENANT},'test','test',${expired})`
        await connection`INSERT INTO siem_export_ack(tenant_id,destination,audit_id) VALUES (${TENANT},${destination},${first})`
      }
      const target = { table, tenantId: TENANT, before: new Date(Date.now() - 365 * DAY) }
      expect(await purgeTarget(target)).toMatchObject({ deleted: 2, locked: false })
      expect(
        await connection`SELECT retention_lost_count::int AS lost FROM siem_export_state WHERE tenant_id=${TENANT} AND destination=${destination}`,
      ).toEqual([{ lost: 1 }])
      expect(
        await connection`SELECT retention_lost_count::int AS lost FROM siem_export_state WHERE tenant_id=${TENANT} AND destination=${disabledDestination}`,
      ).toEqual([{ lost: 0 }])
      expect(await purgeTarget(target)).toMatchObject({ deleted: 0 })
      expect(
        await connection`SELECT retention_lost_count::int AS lost FROM siem_export_state WHERE tenant_id=${TENANT} AND destination=${destination}`,
      ).toEqual([{ lost: 1 }])
      expect(
        await connection`SELECT audit_id,log_id FROM siem_export_ack WHERE tenant_id=${TENANT} AND destination=${destination}`,
      ).toHaveLength(0)
    },
  )

  test("webhook replacement and disabling stop retired destination pending counts and retention losses", async () => {
    const urlA = "https://collector.example/retired"
    const urlB = "https://collector.example/current"
    const destinationA = createHash("sha256").update(urlA).digest("hex")
    const destinationB = createHash("sha256").update(urlB).digest("hex")
    const lostBefore = (await siemExportHealth(TENANT)).retentionLost
    const id = crypto.randomUUID()
    const expired = new Date(Date.now() - 400 * DAY).toISOString()
    const auditCount = Number(
      (await connection`SELECT count(*)::int AS count FROM audit_trail WHERE tenant_id=${TENANT}`)[0]?.count ?? 0,
    )
    const logCount = Number(
      (await connection`SELECT count(*)::int AS count FROM application_log WHERE tenant_id=${TENANT}`)[0]?.count ?? 0,
    )
    await connection`INSERT INTO siem_export_state(tenant_id,destination,include_logs,retention_lost_count) VALUES
      (${TENANT},${destinationA},true,7), (${TENANT},${destinationB},true,11)`
    await connection`UPDATE security_config SET siem_export_enabled=true,siem_export_webhook_url=${urlA},allow_operational_log_export=true WHERE tenant_id=${TENANT}`
    await connection`INSERT INTO application_log(id,tenant_id,service_name,level,message,timestamp)
      VALUES (${id},${TENANT},'test','info','destination switch',${expired})`
    await connection`INSERT INTO siem_export_ack(tenant_id,destination,log_id) VALUES (${TENANT},${destinationA},${id})`
    expect(await siemExportHealth(TENANT)).toMatchObject({
      pending: auditCount + logCount,
      retentionLost: lostBefore + 18,
    })
    await connection`UPDATE security_config SET siem_export_webhook_url=${urlB} WHERE tenant_id=${TENANT}`
    expect(await siemExportHealth(TENANT)).toMatchObject({
      pending: auditCount + logCount + 1,
      retentionLost: lostBefore + 18,
    })
    await connection`UPDATE security_config SET allow_operational_log_export=false WHERE tenant_id=${TENANT}`
    expect(await siemExportHealth(TENANT)).toMatchObject({ pending: auditCount })
    await connection`UPDATE security_config SET allow_operational_log_export=true WHERE tenant_id=${TENANT}`
    const target = { table: "application_log" as const, tenantId: TENANT, before: new Date(Date.now() - 365 * DAY) }
    expect(await purgeTarget(target)).toMatchObject({ deleted: 1 })
    expect(
      await connection`SELECT destination,retention_lost_count::int AS lost FROM siem_export_state WHERE tenant_id=${TENANT} AND destination IN (${destinationA},${destinationB}) ORDER BY retention_lost_count`,
    ).toEqual([
      { destination: destinationA, lost: 7 },
      { destination: destinationB, lost: 12 },
    ])
    await connection`UPDATE security_config SET siem_export_enabled=false WHERE tenant_id=${TENANT}`
    await connection`INSERT INTO application_log(tenant_id,service_name,level,message,timestamp)
      VALUES (${TENANT},'test','info','disabled export',${expired})`
    expect(await siemExportHealth(TENANT)).toMatchObject({ pending: 0, retentionLost: lostBefore + 19 })
    expect(await purgeTarget(target)).toMatchObject({ deleted: 1 })
    expect(await siemExportHealth(TENANT)).toMatchObject({ pending: 0, retentionLost: lostBefore + 19 })
    await connection`UPDATE security_config SET siem_export_enabled=true,allow_operational_log_export=false WHERE tenant_id=${TENANT}`
    await connection`INSERT INTO application_log(tenant_id,service_name,level,message,timestamp)
      VALUES (${TENANT},'test','info','disabled log export',${expired})`
    expect(await purgeTarget(target)).toMatchObject({ deleted: 1 })
    expect(await siemExportHealth(TENANT)).toMatchObject({ pending: auditCount, retentionLost: lostBefore + 19 })
  })
})
