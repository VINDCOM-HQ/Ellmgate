import { and, eq, inArray } from "drizzle-orm"
import { db } from "#db"
import { departmentTable, roleTable, userTable } from "#schema"
import type { SessionExportApi } from "@vindcom/platform-core/schemas/session-export-api"
import { canAccessExport, isLive, type AccessPolicy, type ExportActor, type ExportGrant } from "./access"
import { openTitle, type SealContext } from "./crypto"
import type { StoredGrant } from "./grants"
import { loadOwners, toPurpose, toRecord, type ExportRow, type OwnerInfo } from "./store"

export type ExportStatus = "live" | "expired" | "revoked"

export type ExportSummary = SessionExportApi.Summary

export type NamedGrant = ExportGrant & { readonly label: string }

export function sealContextFor(row: ExportRow): SealContext {
  return {
    tenantId: row.tenantId,
    exportId: row.id,
    ownerUserId: row.ownerUserId,
    formatVersion: row.formatVersion,
    contentSha256: row.contentSha256,
  }
}

export function statusOf(row: Pick<ExportRow, "revokedAt" | "expiresAt">, now: Date): ExportStatus {
  if (row.revokedAt) return "revoked"
  return isLive(row, now) ? "live" : "expired"
}

async function safeTitle(row: ExportRow): Promise<string> {
  try {
    return await openTitle(row.titleEnc, sealContextFor(row))
  } catch {
    return "Unreadable title"
  }
}

export async function summarise(input: {
  actor: ExportActor
  rows: readonly ExportRow[]
  grants: readonly StoredGrant[]
  policy: AccessPolicy
  enterprise: boolean
  now: Date
}): Promise<ExportSummary[]> {
  if (input.rows.length === 0) return []
  const owners = await loadOwners(
    input.actor.tenantId,
    input.rows.map((row) => row.ownerUserId),
  )
  return Promise.all(
    input.rows.map(async (row) => {
      const grants = input.grants.filter((grant) => grant.exportId === row.id)
      const record = toRecord(row)
      const check = (action: Parameters<typeof canAccessExport>[3]) =>
        canAccessExport(input.actor, record, grants, action, input.policy, input.now)
      const view = check("view")
      return {
        id: row.id,
        title: await safeTitle(row),
        tag: row.tag,
        purpose: toPurpose(row.purpose),
        origin: row.origin,
        owner: owners.get(row.ownerUserId) ?? null,
        status: statusOf(row, input.now),
        legalHold: row.legalHold,
        injectionSuspected: row.injectionSuspected,
        createdAt: row.createdAt.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
        revokedAt: row.revokedAt?.toISOString() ?? null,
        bundleBytes: row.bundleBytes,
        stats: { messages: row.messageCount, parts: row.partCount, toolCalls: row.toolCallCount, diffs: row.diffCount },
        producer: { surface: row.producerSurface, version: row.producerVersion },
        redactionCounts: row.redactionCounts,
        audience: {
          users: grants.filter((grant) => grant.subjectType === "user").length,
          roles: grants.filter((grant) => grant.subjectType === "role").length,
          departments: grants.filter((grant) => grant.subjectType === "department").length,
          access: "view",
        },
        permissions: {
          via: view.via,
          readContent: row.contentEnc !== null && check("read_content").allowed,
          update: check("update").allowed,
          revoke: check("revoke").allowed,
          delete: check("delete").allowed && !row.legalHold,
          legalHold: input.enterprise && check("legal_hold").allowed,
          accessLog: check("view_access_log").allowed,
        },
      }
    }),
  )
}

export async function nameGrants(tenantId: string, grants: readonly ExportGrant[]): Promise<NamedGrant[]> {
  const idsOf = (type: ExportGrant["subjectType"]) =>
    grants.filter((grant) => grant.subjectType === type).map((grant) => grant.subjectId)
  const [users, roles, departments] = await Promise.all([
    idsOf("user").length === 0
      ? Promise.resolve([])
      : db()
          .select({ id: userTable.id, label: userTable.email })
          .from(userTable)
          .where(and(eq(userTable.tenantId, tenantId), inArray(userTable.id, idsOf("user")))),
    idsOf("role").length === 0
      ? Promise.resolve([])
      : db()
          .select({ id: roleTable.id, label: roleTable.name })
          .from(roleTable)
          .where(and(eq(roleTable.tenantId, tenantId), inArray(roleTable.id, idsOf("role")))),
    idsOf("department").length === 0
      ? Promise.resolve([])
      : db()
          .select({ id: departmentTable.id, label: departmentTable.name })
          .from(departmentTable)
          .where(and(eq(departmentTable.tenantId, tenantId), inArray(departmentTable.id, idsOf("department")))),
  ])
  const labels = new Map([...users, ...roles, ...departments].map((row) => [row.id, row.label]))
  return grants.map((grant) => ({
    subjectType: grant.subjectType,
    subjectId: grant.subjectId,
    includeSubDepartments: grant.includeSubDepartments,
    access: grant.access,
    label: labels.get(grant.subjectId) ?? "Removed",
  }))
}

export type DescribedGrant = {
  readonly kind: "user" | "role" | "department"
  readonly id: string
  readonly name: string | null
  readonly email: string | null
  readonly includeSubDepartments: boolean
}

const KIND_ORDER: Readonly<Record<DescribedGrant["kind"], number>> = { user: 0, role: 1, department: 2 }

function byKindThenName(left: DescribedGrant, right: DescribedGrant): number {
  const kind = KIND_ORDER[left.kind] - KIND_ORDER[right.kind]
  if (kind !== 0) return kind
  return (left.name ?? left.email ?? "￿").localeCompare(right.name ?? right.email ?? "￿")
}

function presentText(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

export async function describeGrants(tenantId: string, grants: readonly ExportGrant[]): Promise<DescribedGrant[]> {
  const idsOf = (type: ExportGrant["subjectType"]) =>
    grants.filter((grant) => grant.subjectType === type).map((grant) => grant.subjectId)
  const [users, roles, departments] = await Promise.all([
    idsOf("user").length === 0
      ? Promise.resolve([])
      : db()
          .select({ id: userTable.id, displayName: userTable.displayName, email: userTable.email })
          .from(userTable)
          .where(and(eq(userTable.tenantId, tenantId), inArray(userTable.id, idsOf("user")))),
    idsOf("role").length === 0
      ? Promise.resolve([])
      : db()
          .select({ id: roleTable.id, name: roleTable.name })
          .from(roleTable)
          .where(and(eq(roleTable.tenantId, tenantId), inArray(roleTable.id, idsOf("role")))),
    idsOf("department").length === 0
      ? Promise.resolve([])
      : db()
          .select({ id: departmentTable.id, name: departmentTable.name })
          .from(departmentTable)
          .where(and(eq(departmentTable.tenantId, tenantId), inArray(departmentTable.id, idsOf("department")))),
  ])
  const people = new Map(users.map((row) => [row.id, row]))
  const names = new Map([...roles, ...departments].map((row) => [row.id, row.name]))
  return grants
    .map((grant): DescribedGrant => {
      const person = grant.subjectType === "user" ? people.get(grant.subjectId) : undefined
      return {
        kind: grant.subjectType,
        id: grant.subjectId,
        name: person ? presentText(person.displayName) : presentText(names.get(grant.subjectId)),
        email: person ? presentText(person.email) : null,
        includeSubDepartments: grant.subjectType === "department" && grant.includeSubDepartments,
      }
    })
    .sort(byKindThenName)
}
