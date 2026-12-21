#!/usr/bin/env bun
import { join } from "node:path"
import postgres from "postgres"
import { postgresTlsOptions } from "@vindcom/admin-console-core/postgres-tls"
import { hydratePackageDotenvFromDisk } from "./hydrate-package-dotenv.mjs"

hydratePackageDotenvFromDisk(join(import.meta.dir, ".."))

const DATABASE_URL = process.env.DATABASE_URL
if (!DATABASE_URL) {
  process.stderr.write("[admin-bootstrap] DATABASE_URL not set\n")
  process.exit(1)
}

const APPLY = process.argv.includes("--apply")
const REASON = "tenant admin bootstrap migration — earliest tenant user nominated"
const SOURCE = "migration_bootstrap"

type Nomination = {
  tenant: string
  roleId: string
  roleName: string
  subjectId: string
  subjectCreatedAt: string
  status: "nominated" | "assigned" | "already_satisfied" | "blocked_no_user"
}

const client = postgres(DATABASE_URL, { max: 1, ...postgresTlsOptions(DATABASE_URL) })

try {
  const blocked = (await client`
    SELECT r.tenant_id::text AS tenant_id, r.id::text AS role_id, r.name AS role_name
    FROM role r
    WHERE COALESCE((r.permissions ->> 'manage_admin_roles')::boolean, false) = true
      AND r.applicability = 'explicit_groups'
      AND jsonb_array_length(COALESCE(r.idp_group_ids, '[]'::jsonb)) = 0
      AND jsonb_array_length(COALESCE(r.entra_group_ids, '[]'::jsonb)) = 0
    ORDER BY r.tenant_id
  `) as unknown as { tenant_id: string; role_id: string; role_name: string }[]

  const nominations: Nomination[] = []

  for (const role of blocked) {
    const existing = (await client`
      SELECT 1 FROM role_subject_assignment
      WHERE role_id = ${role.role_id}::uuid AND status = 'active' LIMIT 1
    `) as unknown as unknown[]

    if (existing.length > 0) {
      nominations.push({
        tenant: role.tenant_id.slice(0, 8),
        roleId: role.role_id.slice(0, 8),
        roleName: role.role_name,
        subjectId: "(existing active assignment)",
        subjectCreatedAt: "",
        status: "already_satisfied",
      })
      continue
    }

    const candidates = (await client`
      SELECT COALESCE(idp_user_id, entra_object_id) AS subject_id, created_at
      FROM "user"
      WHERE tenant_id = ${role.tenant_id}::uuid
        AND COALESCE(idp_user_id, entra_object_id) IS NOT NULL
      ORDER BY created_at ASC
      LIMIT 1
    `) as unknown as { subject_id: string; created_at: Date }[]

    const candidate = candidates[0]
    if (!candidate) {
      nominations.push({
        tenant: role.tenant_id.slice(0, 8),
        roleId: role.role_id.slice(0, 8),
        roleName: role.role_name,
        subjectId: "(none)",
        subjectCreatedAt: "",
        status: "blocked_no_user",
      })
      continue
    }

    if (APPLY) {
      await client`
        INSERT INTO role_subject_assignment
          (tenant_id, role_id, subject_id, status, source, assigned_by, reason)
        VALUES (
          ${role.tenant_id}::uuid, ${role.role_id}::uuid, ${candidate.subject_id},
          'active', ${SOURCE}, ${SOURCE}, ${REASON}
        )
        ON CONFLICT (role_id, subject_id) DO NOTHING
      `
      await client`
        UPDATE role SET applicability = 'explicit_subjects' WHERE id = ${role.role_id}::uuid
      `
    }

    nominations.push({
      tenant: role.tenant_id.slice(0, 8),
      roleId: role.role_id.slice(0, 8),
      roleName: role.role_name,
      subjectId: `${candidate.subject_id.slice(0, 8)}…`,
      subjectCreatedAt: new Date(candidate.created_at).toISOString(),
      status: APPLY ? "assigned" : "nominated",
    })
  }

  const blockedCount = nominations.filter((n) => n.status === "blocked_no_user").length
  const report = {
    generatedBy: "tenant-admin-bootstrap",
    mode: APPLY ? "apply" : "dry_run",
    blockedAdminRoles: blocked.length,
    nominations,
    tenantsBlockedWithoutUser: blockedCount,
    allTenantsHaveVerifiedAdmin: APPLY && blockedCount === 0 && blocked.length > 0,
    note: APPLY
      ? "assignments written; verify each nominated subject before relying on it"
      : "dry run only — no assignment written; re-run with --apply after approving nominations",
  }

  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  process.exit(blockedCount === 0 ? 0 : 2)
} finally {
  await client.end()
}
