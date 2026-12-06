import type { Sql } from "postgres"

export const PROOF_DIRECTORY_DOMAIN_PATTERN = /^[a-z0-9-]+\.test$/

export type ProofDirectoryPurgeResult = {
  domain: string
  usersDeleted: number
  dependentRowsDeleted: number
}

const DEPENDENT_COLUMNS: ReadonlyArray<readonly [string, string]> = [
  ["getting_started_task_progress", "completed_by_user_id"],
  ["getting_started_user_state", "user_id"],
  ["user_department_membership", "user_id"],
  ["user_behaviour_profile", "user_id"],
  ["user_memory", "user_id"],
  ["chat_session", "user_id"],
]

export function isProofDirectoryDomain(domain: string): boolean {
  return PROOF_DIRECTORY_DOMAIN_PATTERN.test(domain)
}

export async function purgeProofDirectoryUsers(
  sql: Sql<Record<string, unknown>>,
  domain: string,
): Promise<ProofDirectoryPurgeResult> {
  if (!isProofDirectoryDomain(domain)) {
    throw new Error(`refusing to purge directory users for non-.test domain: ${domain}`)
  }
  const suffix = `%@${domain}`

  const targets = await sql<{ id: string }[]>`
    SELECT id::text FROM "user"
    WHERE email LIKE ${suffix}
      AND auth_source = 'oidc'
      AND password_hash IS NULL
      AND is_owner = false
  `
  if (targets.length === 0) {
    return { domain, usersDeleted: 0, dependentRowsDeleted: 0 }
  }
  const ids = targets.map((row) => row.id)

  await sql`
    UPDATE "enrollment_user_key"
    SET "status" = 'revoked', "status_reason" = 'user_deleted', "closed_at" = now()
    WHERE "user_id" = ANY(${ids}::uuid[]) AND "status" = 'active'
  `
  let dependentRowsDeleted = 0
  for (const [table, column] of DEPENDENT_COLUMNS) {
    const deleted = await sql.unsafe(`DELETE FROM "${table}" WHERE "${column}" = ANY($1::uuid[]) RETURNING 1`, [ids])
    dependentRowsDeleted += deleted.length
  }

  const removed = await sql<{ id: string }[]>`
    DELETE FROM "user" WHERE id = ANY(${ids}::uuid[]) RETURNING id::text
  `
  return { domain, usersDeleted: removed.length, dependentRowsDeleted }
}
