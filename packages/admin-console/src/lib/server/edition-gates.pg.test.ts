import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomBytes, randomUUID } from "node:crypto"
import postgres from "postgres"
import { SCRATCH_TEARDOWN_TIMEOUT_MS } from "./pg-test-timeouts.test-fixture"

const SCRATCH_DB = `admin_console_test_edition_${randomBytes(6).toString("hex")}`
const COMMUNITY = randomUUID()
const ENTERPRISE = randomUUID()
let caller = COMMUNITY

function baseDatabaseUrl(): URL | undefined {
  try {
    return new URL(process.env.DATABASE_URL ?? "")
  } catch {
    return undefined
  }
}

function urlForDatabase(name: string): string {
  const parsed = baseDatabaseUrl()
  if (!parsed) throw new Error("DATABASE_URL is not configured")
  parsed.pathname = `/${name}`
  return parsed.toString()
}

async function serverReachable(): Promise<boolean> {
  try {
    const admin = postgres(urlForDatabase("postgres"), { max: 1 })
    try {
      await admin`SELECT 1`
      return true
    } finally {
      await admin.end()
    }
  } catch {
    return false
  }
}

const parsedBase = baseDatabaseUrl()
const available =
  parsedBase !== undefined && /test/i.test(parsedBase.pathname.replace(/^\//, "")) && (await serverReachable())

if (!available) {
  console.warn("[edition-gates.pg] skipped: needs a reachable Postgres and a DATABASE_URL naming a 'test' database")
}

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async () => ({ tenantId: caller, userId: randomUUID(), email: "admin@example.com", roles: [] }),
  requireAuth: async () => ({ tenantId: caller, userId: randomUUID(), email: "admin@example.com", roles: [] }),
}))

let sql: postgres.Sql
let gates: typeof import("./edition-gates")

async function seedTenant(id: string, tier: "community" | "enterprise", deployment: boolean): Promise<void> {
  const slug = `t-${id.slice(0, 8)}`
  await sql`
    INSERT INTO tenant (id, name, slug, entra_directory_id, idp_directory_id, is_deployment_tenant,
      license_tier, license_status, license_key_enc, last_license_check_at, audit_signing_key_enc)
    VALUES (${id}, ${slug}, ${slug}, ${randomUUID()}, ${`dir-${slug}`}, ${deployment},
      ${tier}, 'active', 'sealed-test-key', now(), ${await testAuditSigningKeyEnc()})
  `
}

describe.skipIf(!available)("edition gates against the real licence store", () => {
  beforeAll(async () => {
    const admin = postgres(urlForDatabase("postgres"), { max: 1 })
    try {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${SCRATCH_DB}" WITH (FORCE)`)
      await admin.unsafe(`CREATE DATABASE "${SCRATCH_DB}"`)
    } finally {
      await admin.end()
    }
    const { initDbForScripts } = await import("#db")
    initDbForScripts(urlForDatabase(SCRATCH_DB))
    const { runAutoMigrations } = await import("./auto-migrate")
    await runAutoMigrations()
    sql = postgres(urlForDatabase(SCRATCH_DB), { max: 2 })
    await seedTenant(COMMUNITY, "community", true)
    await seedTenant(ENTERPRISE, "enterprise", false)
    gates = await import("./edition-gates")
  }, 180_000)

  afterAll(async () => {
    await sql?.end()
    const admin = postgres(urlForDatabase("postgres"), { max: 1 })
    try {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${SCRATCH_DB}" WITH (FORCE)`)
    } finally {
      await admin.end()
    }
  }, SCRATCH_TEARDOWN_TIMEOUT_MS)

  test("a Community licence is refused evaluations, the request log, log ingest and security policies", async () => {
    await expect(gates.requireEvaluationsLicense(COMMUNITY)).rejects.toMatchObject({ status: 403 })
    await expect(gates.requireDeploymentLicenseFeature("siemExport")).rejects.toMatchObject({ status: 403 })
    expect(await gates.tenantHasLicenseFeature(COMMUNITY, "gatewayRequestLog")).toBe(false)
    expect(await gates.tenantHasLicenseFeature(COMMUNITY, "basicSecretScanning")).toBe(false)
  })

  test("an Enterprise licence passes the same gates", async () => {
    await expect(gates.requireEvaluationsLicense(ENTERPRISE)).resolves.toBeUndefined()
    expect(await gates.tenantHasLicenseFeature(ENTERPRISE, "evaluations")).toBe(true)
    expect(await gates.tenantHasLicenseFeature(ENTERPRISE, "gatewayRequestLog")).toBe(true)
    expect(await gates.tenantHasLicenseFeature(ENTERPRISE, "dataProtection")).toBe(true)
    expect(await gates.tenantHasLicenseFeature(ENTERPRISE, "basicSecretScanning")).toBe(true)
  })

  test("gated routes return the licence 403 for the Community tenant and serve Enterprise", async () => {
    const runs = await import("../../routes/api/v1/evals/runs/+server")
    const dlp = await import("../../routes/api/v1/dlp-events/+server")
    const runsEvent = () =>
      ({
        request: new Request("http://localhost/api/v1/evals/runs"),
        url: new URL("http://localhost/api/v1/evals/runs"),
      }) as never
    const dlpEvent = () =>
      ({
        request: new Request("http://localhost/api/v1/dlp-events"),
        url: new URL("http://localhost/api/v1/dlp-events"),
      }) as never

    caller = COMMUNITY
    expect((await runs.GET(runsEvent())).status).toBe(403)
    expect((await dlp.GET(dlpEvent())).status).toBe(403)

    caller = ENTERPRISE
    expect((await runs.GET(runsEvent())).status).toBe(200)
    expect((await dlp.GET(dlpEvent())).status).toBe(200)
  })
})
