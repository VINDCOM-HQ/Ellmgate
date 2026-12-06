import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomBytes, randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type postgres from "postgres"
import { createCertificateAuthority, issueLeafCertificate, validFor } from "@vindcom/platform-core/testing/test-pki"
import * as actualEnv from "#runtime-env"
import { parseMigrationStatements } from "../../../scripts/run-migrations"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "./scratch-postgres.test-fixture"
import { MIGRATION_CHAIN_TIMEOUT_MS, SCRATCH_TEARDOWN_TIMEOUT_MS } from "./pg-test-timeouts.test-fixture"

const migrationsDir = join(import.meta.dir, "../../../migrations")
const migration = join(migrationsDir, "0238_network_proxy_settings.sql")
const rollback = join(migrationsDir, "rollback/0238_network_proxy_settings.down.sql")
const trustMigration = join(migrationsDir, "0239_network_trust_settings.sql")
const trustRollback = join(migrationsDir, "rollback/0239_network_trust_settings.down.sql")
const resolveMigration = join(migrationsDir, "0240_network_proxy_resolves_names.sql")
const resolveRollback = join(migrationsDir, "rollback/0240_network_proxy_resolves_names.down.sql")
const appRole = `network_proxy_rls_test_${randomBytes(6).toString("hex")}`
const TENANT_A = randomUUID()
const TENANT_B = randomUUID()
const PASSWORD = "Pr0xy-secret-value-81f2"
const USERNAME = "svc-ellmgate-proxy"

const ENCRYPTION_KEY = randomBytes(32).toString("hex")

mock.module("#runtime-env", () => ({
  ...actualEnv,
  env: () => ({ ENCRYPTION_KEY }),
}))

const available = await scratchPostgresAvailable()
if (!available)
  console.warn("[network-proxy-settings.postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

async function applyFile(sql: postgres.Sql, path: string): Promise<void> {
  for (const statement of parseMigrationStatements(readFileSync(path, "utf8"))) {
    await sql.unsafe(statement)
  }
}

async function rejection(run: () => Promise<unknown>): Promise<{ code?: string; constraint?: string }> {
  try {
    await run()
  } catch (error) {
    const { code, constraint_name } = error as { code?: string; constraint_name?: string }
    return { code, constraint: constraint_name }
  }
  return {}
}

async function asTenant<T>(sql: postgres.Sql, tenantId: string, run: (tx: postgres.TransactionSql) => Promise<T>) {
  return sql.begin(async (tx) => {
    await tx.unsafe(`SET LOCAL ROLE "${appRole}"`)
    await tx`SELECT set_config('app.tenant_id', ${tenantId}, true)`
    return run(tx)
  })
}

describe.skipIf(!available)("network proxy settings against real PostgreSQL", () => {
  let scratch: ScratchDatabase | undefined
  let store: typeof import("./network-proxy-settings")
  let trust: typeof import("./network-trust-settings")

  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("network_proxy"), () => true)
    await scratch.migrate()
    await scratch.sql.unsafe(`CREATE ROLE "${appRole}" NOLOGIN NOSUPERUSER NOBYPASSRLS`)
    await scratch.sql.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON "network_proxy_settings" TO "${appRole}"`)
    for (const [id, slug] of [
      [TENANT_A, `proxy-a-${randomBytes(3).toString("hex")}`],
      [TENANT_B, `proxy-b-${randomBytes(3).toString("hex")}`],
    ] as const) {
      await scratch.sql`
        INSERT INTO tenant (id, name, slug, entra_directory_id, idp_directory_id, audit_signing_key_enc)
        VALUES (${id}, ${slug}, ${slug}, ${randomUUID()}, ${randomUUID()}, ${await testAuditSigningKeyEnc()})
      `
    }
    process.env.DATABASE_URL = scratch.url
    store = await import("./network-proxy-settings")
    trust = await import("./network-trust-settings")
  }, MIGRATION_CHAIN_TIMEOUT_MS)

  afterAll(async () => {
    await scratch?.sql.unsafe(`DROP OWNED BY "${appRole}"`).catch(() => undefined)
    await scratch?.sql.unsafe(`DROP ROLE IF EXISTS "${appRole}"`).catch(() => undefined)
    await scratch?.drop()
  }, SCRATCH_TEARDOWN_TIMEOUT_MS)

  test("saves, encrypts credentials at rest and delivers them only in the agent block", async () => {
    expect(await store.loadNetworkProxySettings(TENANT_A)).toEqual({
      enabled: false,
      url: null,
      bypass: [],
      credentialsConfigured: false,
      shareCredentialsWithTools: false,
      proxyResolvesNames: false,
      updatedAt: null,
    })
    expect(await store.loadAgentNetworkProxy(TENANT_A)).toBeUndefined()
    const [beforeTenant] = await scratch!.sql`SELECT updated_at FROM tenant WHERE id = ${TENANT_A}`

    const saved = await store.saveNetworkProxySettings(
      TENANT_A,
      {
        enabled: true,
        url: "http://proxy.corp.example:8080",
        bypass: ["corp.example", "10.0.0.0/8"],
        credentials: { username: USERNAME, password: PASSWORD },
      },
      null,
    )
    expect(saved.credentials).toBe("replaced")
    expect(saved.after).toMatchObject({
      enabled: true,
      url: "http://proxy.corp.example:8080",
      bypass: ["corp.example", "10.0.0.0/8"],
      credentialsConfigured: true,
    })
    expect(JSON.stringify(saved)).not.toContain(PASSWORD)
    expect(JSON.stringify(saved)).not.toContain(USERNAME)

    const [raw] = await scratch!.sql`
      SELECT credentials_enc, row_to_json(network_proxy_settings)::text AS whole
      FROM network_proxy_settings WHERE tenant_id = ${TENANT_A}
    `
    expect(raw?.credentials_enc).toBeString()
    expect(raw?.whole).not.toContain(PASSWORD)
    expect(raw?.whole).not.toContain(USERNAME)
    const [afterTenant] = await scratch!.sql`SELECT updated_at FROM tenant WHERE id = ${TENANT_A}`
    expect(new Date(afterTenant?.updated_at).getTime()).toBeGreaterThan(new Date(beforeTenant?.updated_at).getTime())

    expect(await store.loadAgentNetworkProxy(TENANT_A)).toEqual({
      url: "http://proxy.corp.example:8080",
      bypass: ["corp.example", "10.0.0.0/8"],
      credentials: { username: USERNAME, password: PASSWORD },
    })
    expect(await store.loadAgentNetworkProxy(TENANT_B)).toBeUndefined()
  })

  test("keeps credentials only for the same proxy URL and clears them on request", async () => {
    const kept = await store.saveNetworkProxySettings(
      TENANT_A,
      { enabled: true, url: "http://proxy.corp.example:8080", bypass: [] },
      null,
    )
    expect(kept.credentials).toBe("kept")
    expect(kept.after.credentialsConfigured).toBe(true)

    await expect(
      store.saveNetworkProxySettings(
        TENANT_A,
        { enabled: true, url: "http://other-proxy.example:3128", bypass: [] },
        null,
      ),
    ).rejects.toMatchObject({
      status: 400,
      message: store.CREDENTIALS_REQUIRED_FOR_NEW_URL,
      code: "proxy_credentials_required",
    })

    const cleared = await store.saveNetworkProxySettings(
      TENANT_A,
      { enabled: true, url: "http://other-proxy.example:3128", bypass: [], credentials: null },
      null,
    )
    expect(cleared.credentials).toBe("cleared")
    expect(cleared.after.credentialsConfigured).toBe(false)
    expect(await store.loadAgentNetworkProxy(TENANT_A)).toEqual({ url: "http://other-proxy.example:3128", bypass: [] })

    const disabled = await store.saveNetworkProxySettings(
      TENANT_A,
      { enabled: false, url: "http://other-proxy.example:3128", bypass: [] },
      null,
    )
    expect(disabled.after.enabled).toBe(false)
    expect(await store.loadAgentNetworkProxy(TENANT_A)).toBeUndefined()
  })

  test("the database enforces the value checks", async () => {
    const values = { code: "23514", constraint: "network_proxy_settings_values_check" }
    await scratch!.sql`DELETE FROM network_proxy_settings WHERE tenant_id = ${TENANT_B}`
    expect(
      await rejection(
        () => scratch!.sql`INSERT INTO network_proxy_settings (tenant_id, enabled) VALUES (${TENANT_B}, true)`,
      ),
    ).toEqual(values)
    expect(
      await rejection(
        () =>
          scratch!.sql`INSERT INTO network_proxy_settings (tenant_id, url) VALUES (${TENANT_B}, 'socks5://proxy:1080')`,
      ),
    ).toEqual(values)
    expect(
      await rejection(
        () => scratch!.sql`
          INSERT INTO network_proxy_settings (tenant_id, bypass)
          VALUES (${TENANT_B}, (SELECT jsonb_agg(g::text) FROM generate_series(1, 101) g))
        `,
      ),
    ).toEqual(values)
  })

  test("row level security keeps a foreign-tenant negative control out of reach", async () => {
    await scratch!.sql`DELETE FROM network_proxy_settings WHERE tenant_id = ${TENANT_B}`
    await asTenant(scratch!.sql, TENANT_B, async (tx) => {
      await tx`INSERT INTO network_proxy_settings (tenant_id, enabled, url) VALUES (${TENANT_B}, true, 'http://b-proxy:8080')`
    })
    const seenByA = await asTenant(
      scratch!.sql,
      TENANT_A,
      (tx) => tx`SELECT tenant_id::text AS tenant FROM network_proxy_settings`,
    )
    expect(seenByA.map((row) => row.tenant)).toEqual([TENANT_A])
    const updated = await asTenant(
      scratch!.sql,
      TENANT_A,
      (tx) => tx`UPDATE network_proxy_settings SET url = 'http://evil:8080' WHERE tenant_id = ${TENANT_B} RETURNING id`,
    )
    expect(updated.length).toBe(0)
    expect(
      await rejection(() =>
        asTenant(
          scratch!.sql,
          TENANT_A,
          (tx) => tx`INSERT INTO network_proxy_settings (tenant_id) VALUES (${randomUUID()})`,
        ),
      ),
    ).toMatchObject({ code: "42501" })
    const unscoped = await scratch!.sql.begin(async (tx) => {
      await tx.unsafe(`SET LOCAL ROLE "${appRole}"`)
      return tx`SELECT id FROM network_proxy_settings`
    })
    expect(unscoped.length).toBe(0)
  })

  test("credentials reach agent tools only when the administrator shares them", async () => {
    await store.saveNetworkProxySettings(
      TENANT_A,
      {
        enabled: true,
        url: "http://proxy.corp.example:8080",
        bypass: [],
        credentials: { username: USERNAME, password: PASSWORD },
        shareCredentialsWithTools: true,
      },
      null,
    )
    expect((await store.loadNetworkProxySettings(TENANT_A)).shareCredentialsWithTools).toBe(true)
    expect(await store.loadAgentNetworkProxy(TENANT_A)).toMatchObject({ shareCredentialsWithTools: true })
    await store.saveNetworkProxySettings(
      TENANT_A,
      {
        enabled: true,
        url: "http://proxy.corp.example:8080",
        bypass: [],
        credentials: null,
        shareCredentialsWithTools: true,
      },
      null,
    )
    expect(await store.loadAgentNetworkProxy(TENANT_A)).toEqual({ url: "http://proxy.corp.example:8080", bypass: [] })
    await store.saveNetworkProxySettings(TENANT_A, { enabled: false, url: null, bypass: [] }, null)
  })

  test("the proxy resolves names for agents only when the administrator allows it", async () => {
    const base = { enabled: true, url: "http://proxy.corp.example:8080", bypass: [], credentials: null }
    const allowed = await store.saveNetworkProxySettings(TENANT_A, { ...base, proxyResolvesNames: true }, null)
    expect(allowed.before.proxyResolvesNames).toBe(false)
    expect(allowed.after.proxyResolvesNames).toBe(true)
    expect(await store.loadAgentNetworkProxy(TENANT_A)).toEqual({
      url: "http://proxy.corp.example:8080",
      bypass: [],
      proxyResolvesNames: true,
    })
    expect(await store.loadAgentNetworkProxy(TENANT_B)).not.toMatchObject({ proxyResolvesNames: true })
    const reverted = await store.saveNetworkProxySettings(TENANT_A, base, null)
    expect(reverted.after.proxyResolvesNames).toBe(false)
    expect(await store.loadAgentNetworkProxy(TENANT_A)).toEqual({ url: "http://proxy.corp.example:8080", bypass: [] })
    await store.saveNetworkProxySettings(TENANT_A, { enabled: false, url: null, bypass: [] }, null)
  })

  test("the name resolution migration is idempotent and rolls back cleanly", async () => {
    const column = () => scratch!.sql`
      SELECT column_default, is_nullable FROM information_schema.columns
      WHERE table_name = 'network_proxy_settings' AND column_name = 'proxy_resolves_names'
    `
    await applyFile(scratch!.sql, resolveMigration)
    expect(await column()).toEqual([{ column_default: "false", is_nullable: "NO" }])
    await applyFile(scratch!.sql, resolveRollback)
    expect(await column()).toHaveLength(0)
    const [unrecorded] = await scratch!.sql`
      SELECT count(*)::int AS rows FROM "__migrations" WHERE "name" = '0240_network_proxy_resolves_names'
    `
    expect(unrecorded).toEqual({ rows: 0 })
    await applyFile(scratch!.sql, resolveMigration)
    expect(await column()).toHaveLength(1)
  })

  test("trusted authorities are validated, stored per tenant and delivered to agents", async () => {
    const authority = await createCertificateAuthority("Bank Inspection Root")
    const leaf = await issueLeafCertificate({
      name: "proxy.corp.example",
      issuer: authority,
      subjectAltNames: [{ type: "dns", value: "proxy.corp.example" }],
      validity: validFor(24 * 60 * 60 * 1000),
    })
    await expect(trust.saveTrustedCertificates(TENANT_A, { certificates: [leaf.certPem] }, null)).rejects.toMatchObject(
      {
        status: 400,
        code: "ca_not_ca",
        index: 0,
      },
    )
    const saved = await trust.saveTrustedCertificates(TENANT_A, { certificates: [authority.certPem] }, null)
    expect(saved.after.certificates).toHaveLength(1)
    expect(saved.after.certificates[0]?.usable).toBe(true)
    expect(saved.after.certificates[0]?.summary?.subject).toContain("CN=Bank Inspection Root")
    expect(await trust.loadAgentTrustedCertificates(TENANT_A)).toEqual([authority.certPem])
    expect(await trust.loadAgentTrustedCertificates(TENANT_B)).toBeUndefined()
    expect((await store.loadNetworkProxySettings(TENANT_A)).enabled).toBe(false)
    await trust.saveTrustedCertificates(TENANT_A, { certificates: [] }, null)
    expect(await trust.loadAgentTrustedCertificates(TENANT_A)).toBeUndefined()
    const values = { code: "23514", constraint: "network_proxy_settings_trust_check" }
    expect(
      await rejection(
        () => scratch!.sql`
          UPDATE network_proxy_settings
          SET trusted_ca_certificates = (SELECT jsonb_agg(g::text) FROM generate_series(1, 11) g)
          WHERE tenant_id = ${TENANT_A}
        `,
      ),
    ).toEqual(values)
  })

  test("the trust migration is idempotent and rolls back cleanly", async () => {
    await applyFile(scratch!.sql, trustMigration)
    await applyFile(scratch!.sql, trustRollback)
    const columns = await scratch!.sql`
      SELECT column_name FROM information_schema.columns
      WHERE table_name = 'network_proxy_settings' AND column_name IN ('trusted_ca_certificates', 'share_credentials_with_tools')
    `
    expect(columns).toHaveLength(0)
    const [unrecorded] = await scratch!.sql`
      SELECT count(*)::int AS rows FROM "__migrations" WHERE "name" = '0239_network_trust_settings'
    `
    expect(unrecorded).toEqual({ rows: 0 })
    await applyFile(scratch!.sql, trustMigration)
    const restored = await scratch!.sql`
      SELECT column_name FROM information_schema.columns
      WHERE table_name = 'network_proxy_settings' AND column_name IN ('trusted_ca_certificates', 'share_credentials_with_tools')
    `
    expect(restored).toHaveLength(2)
  })

  test("the migration is idempotent and rolls back cleanly", async () => {
    await applyFile(scratch!.sql, migration)
    const [rls] = await scratch!.sql`
      SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'network_proxy_settings'
    `
    expect(rls).toEqual({ relrowsecurity: true, relforcerowsecurity: true })
    await scratch!.sql.unsafe(`REVOKE ALL ON "network_proxy_settings" FROM "${appRole}"`)
    await applyFile(scratch!.sql, rollback)
    const [dropped] = await scratch!
      .sql`SELECT count(*)::int AS tables FROM pg_class WHERE relname = 'network_proxy_settings'`
    expect(dropped).toEqual({ tables: 0 })
    const [unrecorded] = await scratch!.sql`
      SELECT count(*)::int AS rows FROM "__migrations" WHERE "name" = '0238_network_proxy_settings'
    `
    expect(unrecorded).toEqual({ rows: 0 })
    await applyFile(scratch!.sql, migration)
    const [restored] = await scratch!
      .sql`SELECT count(*)::int AS tables FROM pg_class WHERE relname = 'network_proxy_settings'`
    expect(restored).toEqual({ tables: 1 })
  })
})
