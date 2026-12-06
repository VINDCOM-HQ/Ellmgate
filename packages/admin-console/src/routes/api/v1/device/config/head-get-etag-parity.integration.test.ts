import { afterAll, beforeAll, describe, expect, mock, test, setDefaultTimeout } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { DATABASE_FIXTURE_TIMEOUT_MS } from "../../../../../lib/server/pg-test-timeouts.test-fixture"
import { eq, sql } from "drizzle-orm"

const TENANT_ID = "3e7c1a10-0000-4000-8000-0000000002a1"
const USER_ID = "3e7c1a10-0000-4000-8000-0000000002a2"
const ROLE_ID = "3e7c1a10-0000-4000-8000-0000000002a3"
const KEY_ID = "3e7c1a10-0000-4000-8000-0000000002a4"
const POLICY_ID = "3e7c1a10-0000-4000-8000-0000000002a5"

const GATEWAY_URLS = [undefined, "https://gateway.parity.invalid"] as const
const GRANT_COUNTS = [0, 1, 2] as const
const MEMBERSHIP_COUNTS = [0, 1, 2] as const
const POLICY_ENABLED = [true, false] as const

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
    "[head-get-etag-parity] skipped — only runs against a dedicated database whose name contains 'test' (set DATABASE_URL accordingly)",
  )
}

let gatewayUrlOverride: string | undefined

import * as __actualEnv from "#runtime-env"
import * as actualModelsDev from "#lib/server/models-dev.ts"
import { modelsDevFixture } from "#lib/server/model-limits.test-fixture.ts"

const realModelsDev = { ...actualModelsDev }
mock.module("#lib/server/models-dev.ts", () => modelsDevFixture(realModelsDev))

setDefaultTimeout(DATABASE_FIXTURE_TIMEOUT_MS)
const __realEnvExports = { ...__actualEnv }
mock.module("#runtime-env", () => ({
  ...__realEnvExports,
  env: () => ({ ...__realEnvExports.env(), GATEWAY_URL: gatewayUrlOverride }),
}))

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => ({
    tenantId: TENANT_ID,
    userId: USER_ID,
    subjectSpace: "console" as const,
    email: "etag-parity@ellmgate.invalid",
    roles: [] as string[],
    session: null,
  }),
}))

async function seedBaseFixture(): Promise<void> {
  const { db } = await import("#db")
  const { tenantTable, userTable, roleTable, integrationAccessKeyTable } = await import("#schema")

  await db().delete(tenantTable).where(eq(tenantTable.id, TENANT_ID))
  await db()
    .insert(tenantTable)
    .values({
      id: TENANT_ID,
      name: "ETag Parity Tenant",
      slug: `etag-parity-${TENANT_ID}`,
      entraDirectoryId: TENANT_ID,
      idpDirectoryId: TENANT_ID,
      auditSigningKeyEnc: await testAuditSigningKeyEnc(),
    })
  await db().insert(userTable).values({
    id: USER_ID,
    tenantId: TENANT_ID,
    entraObjectId: USER_ID,
    idpUserId: "local:etag-parity@ellmgate.invalid",
    email: "etag-parity@ellmgate.invalid",
    displayName: "ETag Parity",
    authSource: "local",
    enabled: true,
  })
  await db().insert(roleTable).values({ id: ROLE_ID, tenantId: TENANT_ID, name: "etag-parity-role" })
  await db()
    .insert(integrationAccessKeyTable)
    .values({
      id: KEY_ID,
      tenantId: TENANT_ID,
      actingUserId: USER_ID,
      tokenHash: `etag-parity-${KEY_ID}`,
      label: "ETag Parity Key",
      createdBy: USER_ID,
    })
}

async function applyPermutation(grants: number, memberships: number, policyEnabled: boolean): Promise<void> {
  const { db } = await import("#db")
  const { gatewayMcpToolAllowlistTable, roleSubjectAssignmentTable, policyTable } = await import("#schema")

  await db().delete(gatewayMcpToolAllowlistTable).where(eq(gatewayMcpToolAllowlistTable.tenantId, TENANT_ID))
  await db().delete(roleSubjectAssignmentTable).where(eq(roleSubjectAssignmentTable.tenantId, TENANT_ID))
  await db().delete(policyTable).where(eq(policyTable.tenantId, TENANT_ID))

  for (let i = 0; i < grants; i++) {
    await db()
      .insert(gatewayMcpToolAllowlistTable)
      .values({
        tenantId: TENANT_ID,
        integrationAccessKeyId: KEY_ID,
        capabilityKind: "mcp_tool",
        capabilityNameNormalised: `parity__tool_${i}`,
      })
  }
  for (let i = 0; i < memberships; i++) {
    await db()
      .insert(roleSubjectAssignmentTable)
      .values({
        tenantId: TENANT_ID,
        roleId: ROLE_ID,
        subjectId: `local:parity-subject-${i}@ellmgate.invalid`,
        source: "manual",
        assignedBy: "integration-test",
        reason: "parity permutation",
      })
  }
  await db()
    .insert(policyTable)
    .values({
      id: POLICY_ID,
      tenantId: TENANT_ID,
      name: "etag-parity-policy",
      type: "tool",
      rules: [{ permission: "shell", pattern: "rm -rf *", action: "deny" }],
      roleIds: [],
      priority: 0,
      enabled: policyEnabled,
    })
}

function agentConfigRequest(): Request {
  return new Request("http://localhost/api/v1/device/config", {
    headers: { Authorization: "Bearer irrelevant-mocked-auth" },
  })
}

async function headETag(): Promise<string | null> {
  const { HEAD } = await import("./+server")
  const request = agentConfigRequest()
  const response = await HEAD({ request, url: new URL(request.url) } as never)
  expect(response.status).toBe(200)
  return response.headers.get("ETag")
}

async function getETag(): Promise<string | null> {
  const { GET } = await import("./+server")
  const request = agentConfigRequest()
  const response = await GET({ request, url: new URL(request.url) } as never)
  expect(response.status).toBe(200)
  return response.headers.get("ETag")
}

describe.skipIf(!available)("agent config ETag — HEAD/GET parity (real Postgres)", () => {
  beforeAll(async () => {
    await seedBaseFixture()
  })

  afterAll(async () => {
    if (!available) return
    const { db } = await import("#db")
    const { tenantTable } = await import("#schema")
    await db().delete(tenantTable).where(eq(tenantTable.id, TENANT_ID))
    mock.restore()
  })

  test("head_and_get_produce_identical_etags_for_every_input_permutation", async () => {
    const seen: { permutation: string; etag: string }[] = []

    for (const gatewayUrl of GATEWAY_URLS) {
      for (const grants of GRANT_COUNTS) {
        for (const memberships of MEMBERSHIP_COUNTS) {
          for (const policyEnabled of POLICY_ENABLED) {
            gatewayUrlOverride = gatewayUrl
            await applyPermutation(grants, memberships, policyEnabled)

            const permutation = `gateway=${gatewayUrl ?? "unset"} grants=${grants} memberships=${memberships} policyEnabled=${policyEnabled}`
            const fromHead = await headETag()
            const fromGet = await getETag()

            expect(fromHead).not.toBeNull()
            expect({ permutation, etag: fromGet }).toEqual({ permutation, etag: fromHead })

            seen.push({ permutation, etag: fromHead as string })
          }
        }
      }
    }

    expect(seen).toHaveLength(
      GATEWAY_URLS.length * GRANT_COUNTS.length * MEMBERSHIP_COUNTS.length * POLICY_ENABLED.length,
    )
    expect(new Set(seen.map((s) => s.etag)).size).toBe(seen.length)
  }, 300_000)

  test("agents_md_template_changes_move_head_and_get_together", async () => {
    const { db, withTenantDbTransaction } = await import("#db")
    const { agentsMdTemplateTable, agentsMdUserAssignmentTable } = await import("#schema")
    const { sha256Hex } = await import("#lib/server/agents-md/content.ts")
    gatewayUrlOverride = undefined
    await applyPermutation(0, 0, true)

    const insertTemplate = (id: string, name: string, content: string, isDefault: boolean) =>
      withTenantDbTransaction(TENANT_ID, (tx) =>
        tx.insert(agentsMdTemplateTable).values({
          id,
          tenantId: TENANT_ID,
          name,
          content,
          contentSha256: sha256Hex(content),
          isDefault,
        }),
      )

    const etags: string[] = []
    const agentsMdShas: Array<string | null> = []
    const capture = async () => {
      const fromHead = await headETag()
      const fromGet = await getETag()
      expect(fromGet).toBe(fromHead)
      etags.push(fromHead as string)
      const { GET } = await import("./+server")
      const request = agentConfigRequest()
      const body = await (await GET({ request, url: new URL(request.url) } as never)).json()
      agentsMdShas.push(body.agentsMd?.sha256 ?? null)
    }

    await capture()
    await insertTemplate("3e7c1a10-0000-4000-8000-0000000002b1", "Default", "# Default\n", true)
    await capture()
    await insertTemplate("3e7c1a10-0000-4000-8000-0000000002b2", "Personal", "# Personal\n", false)
    await withTenantDbTransaction(TENANT_ID, (tx) =>
      tx.insert(agentsMdUserAssignmentTable).values({
        tenantId: TENANT_ID,
        userId: USER_ID,
        templateId: "3e7c1a10-0000-4000-8000-0000000002b2",
      }),
    )
    await capture()
    await withTenantDbTransaction(TENANT_ID, (tx) =>
      tx.delete(agentsMdUserAssignmentTable).where(eq(agentsMdUserAssignmentTable.tenantId, TENANT_ID)),
    )
    await capture()

    expect(agentsMdShas).toEqual([null, sha256Hex("# Default\n"), sha256Hex("# Personal\n"), sha256Hex("# Default\n")])
    expect(new Set(etags.slice(0, 3)).size).toBe(3)
    expect(etags[3]).not.toBe(etags[2])
    await db().delete(agentsMdTemplateTable).where(eq(agentsMdTemplateTable.tenantId, TENANT_ID))
  }, 120_000)
})
