import { z } from "zod"
import type { tenantDataKeyRotationTable } from "#schema"

export const FamilyProgress = z.strictObject({
  resealed: z.number().int().min(0),
  remaining: z.number().int().min(0),
  unreadable: z.number().int().min(0),
})
export type FamilyProgress = z.infer<typeof FamilyProgress>

export const UnregisteredColumn = z.strictObject({
  table: z.string().min(1).max(63),
  column: z.string().min(1).max(63),
  count: z.number().int().min(0),
})
export type UnregisteredColumn = z.infer<typeof UnregisteredColumn>

export const RotationProgress = z.strictObject({
  families: z.record(z.string(), FamilyProgress).default({}),
  unregistered: z.array(UnregisteredColumn).default([]),
})
export type RotationProgress = z.infer<typeof RotationProgress>

export const RotationBlockedReason = z.enum([
  "tenant_secret_unreadable",
  "unregistered_sealed_column",
  "enterprise_families_unavailable",
  "family_descriptor_invalid",
  "family_descriptor_missing",
])
export type RotationBlockedReason = z.infer<typeof RotationBlockedReason>

export const RotationPhase = z.enum(["resealing", "retiring", "blocked", "completed", "cancelled"])
export type RotationPhase = z.infer<typeof RotationPhase>

export const RotationView = z.strictObject({
  id: z.string(),
  status: z.enum(["running", "completed", "cancelled"]),
  phase: RotationPhase,
  fromVersion: z.number().int(),
  toVersion: z.number().int(),
  resealed: z.number().int(),
  remaining: z.number().int(),
  unreadable: z.number().int(),
  blockedReason: RotationBlockedReason.nullable(),
  families: z.array(
    z.strictObject({
      family: z.string(),
      resealed: z.number().int(),
      remaining: z.number().int(),
      unreadable: z.number().int(),
    }),
  ),
  startedAt: z.string(),
  updatedAt: z.string(),
  completedAt: z.string().nullable(),
  cancelledAt: z.string().nullable(),
})
export type RotationView = z.infer<typeof RotationView>

export type RotationRow = typeof tenantDataKeyRotationTable.$inferSelect

export function parseProgress(value: unknown): RotationProgress {
  const parsed = RotationProgress.safeParse(value)
  return parsed.success ? parsed.data : { families: {}, unregistered: [] }
}

function phaseOf(row: RotationRow, blockedReason: RotationBlockedReason | null): RotationPhase {
  if (row.status === "completed") return "completed"
  if (row.status === "cancelled") return "cancelled"
  if (blockedReason) return "blocked"
  return row.remainingCount === 0 && row.resealedAt ? "retiring" : "resealing"
}

export function rotationView(row: RotationRow): RotationView {
  const progress = parseProgress(row.progress)
  const blocked = RotationBlockedReason.safeParse(row.blockedReason)
  const blockedReason = blocked.success ? blocked.data : null
  return {
    id: row.id,
    status: row.status,
    phase: phaseOf(row, blockedReason),
    fromVersion: row.fromVersion,
    toVersion: row.toVersion,
    resealed: row.resealedCount,
    remaining: row.remainingCount,
    unreadable: row.unreadableCount,
    blockedReason,
    families: Object.entries(progress.families)
      .map(([family, counts]) => ({ family, ...counts }))
      .sort((left, right) => left.family.localeCompare(right.family)),
    startedAt: row.startedAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    cancelledAt: row.cancelledAt ? row.cancelledAt.toISOString() : null,
  }
}

export const ROTATION_JOB_KIND = "tenant_data_key_rotation"

export const ROTATION_CANCELLED_ERROR = {
  code: "rotation_cancelled",
  message: "The data key rotation was cancelled. The previous key stays active and every stored value stays readable.",
} as const

export type RotationJob = {
  readonly jobId: string
  readonly kind: typeof ROTATION_JOB_KIND
  readonly status: "running" | "succeeded" | "failed"
  readonly createdAt: string
  readonly finishedAt: string | null
  readonly result: { readonly fromVersion: number; readonly toVersion: number; readonly resealed: number } | null
  readonly error: { readonly code: string; readonly message: string } | null
  readonly rotation: RotationView
}

function jobStatus(view: RotationView): RotationJob["status"] {
  if (view.status === "completed") return "succeeded"
  return view.status === "cancelled" ? "failed" : "running"
}

export function rotationJob(view: RotationView): RotationJob {
  const status = jobStatus(view)
  return {
    jobId: view.id,
    kind: ROTATION_JOB_KIND,
    status,
    createdAt: view.startedAt,
    finishedAt: view.completedAt ?? view.cancelledAt,
    result:
      status === "succeeded"
        ? { fromVersion: view.fromVersion, toVersion: view.toVersion, resealed: view.resealed }
        : null,
    error: status === "failed" ? { ...ROTATION_CANCELLED_ERROR } : null,
    rotation: view,
  }
}

export function rotationJobPath(jobId: string): string {
  return `/api/v1/security/tenant-key/rotations/${encodeURIComponent(jobId)}`
}
