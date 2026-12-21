import { join } from "node:path"
import { hydratePackageDotenvFromDisk } from "./hydrate-package-dotenv.mjs"

hydratePackageDotenvFromDisk(join(import.meta.dir, ".."))

import postgres from "postgres"
import { postgresTlsOptions } from "@vindcom/admin-console-core/postgres-tls"
import { selectPrimaryMembershipAt } from "../src/lib/server/department-logic"

const DATABASE_URL = process.env.DATABASE_URL
if (!DATABASE_URL) {
  console.error("DATABASE_URL is required")
  process.exit(1)
}

const dryRun = process.argv.includes("--dry-run")
const tenantArg = process.argv.find((arg) => arg.startsWith("--tenant="))
const tenantFilter = tenantArg?.split("=")[1]

interface UsageRow {
  id: string
  tenant_id: string
  user_id: string | null
  date: string
}

interface MembershipRow {
  id: string
  is_primary: boolean
  effective_from: Date
  effective_to: Date | null
  department_id: string
  cost_centre: string
  status: string
}

async function resolvePrimaryDepartmentAt(
  client: postgres.Sql,
  tenantId: string,
  userId: string,
  at: Date,
): Promise<{ departmentId: string; costCentre: string; membershipId: string } | null> {
  const memberships = await client<MembershipRow[]>`
    SELECT
      m.id,
      m.is_primary,
      m.effective_from,
      m.effective_to,
      m.department_id,
      d.cost_centre,
      d.status
    FROM user_department_membership m
    INNER JOIN department d ON d.id = m.department_id
    WHERE m.tenant_id = ${tenantId} AND m.user_id = ${userId}
  `

  const selected = selectPrimaryMembershipAt(
    memberships.map((row) => ({
      id: row.id,
      isPrimary: row.is_primary,
      effectiveFrom: row.effective_from,
      effectiveTo: row.effective_to,
      departmentId: row.department_id,
      costCentre: row.cost_centre,
      status: row.status,
    })),
    at,
  )

  if (!selected || selected.status !== "active") return null

  return {
    departmentId: selected.departmentId,
    costCentre: selected.costCentre,
    membershipId: selected.id,
  }
}

async function main(): Promise<void> {
  const client = postgres(DATABASE_URL, { ...postgresTlsOptions(DATABASE_URL) })

  const rows = tenantFilter
    ? await client<UsageRow[]>`
        SELECT id, tenant_id, user_id, date::text AS date
        FROM token_usage_daily
        WHERE department_id IS NULL AND tenant_id = ${tenantFilter}
      `
    : await client<UsageRow[]>`
        SELECT id, tenant_id, user_id, date::text AS date
        FROM token_usage_daily
        WHERE department_id IS NULL
      `

  let updated = 0
  let unassigned = 0

  for (const row of rows) {
    if (!row.user_id) {
      unassigned += 1
      continue
    }

    const at = new Date(`${row.date}T23:59:59Z`)
    const attribution = await resolvePrimaryDepartmentAt(client, row.tenant_id, row.user_id, at)

    if (!attribution) {
      unassigned += 1
      continue
    }

    if (!dryRun) {
      await client`
        UPDATE token_usage_daily
        SET
          department_id = ${attribution.departmentId},
          cost_centre = ${attribution.costCentre},
          membership_id = ${attribution.membershipId}
        WHERE id = ${row.id}
      `
    }
    updated += 1
  }

  console.log(
    JSON.stringify({
      dryRun,
      scanned: rows.length,
      updated,
      unassigned,
      tenantFilter: tenantFilter ?? null,
    }),
  )

  await client.end()
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
