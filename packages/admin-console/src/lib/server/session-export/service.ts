import { randomUUID } from "node:crypto"
import { z } from "zod"
import { sessionExportTable } from "#schema"
import { SessionExport } from "@vindcom/platform-core/schemas/session-export"
import type { SessionExportApi } from "@vindcom/platform-core/schemas/session-export-api"
import { Jcs } from "@vindcom/platform-core/util/jcs"
import { ApiError } from "#lib/server/api-utils.ts"
import { canAccessExport, parseExportId } from "./access"
import { loadAccessLog } from "./audit"
import { openContent, sealExport } from "./crypto"
import { communitySecretScanner, composeScanners, loadEnterpriseScanner, type TextScanner } from "./dlp"
import { replaceGrants, resolveGrants } from "./grants"
import { denyAsNotFound, guardRateLimit, record, type ExportRequestContext } from "./http"
import {
  assertUploadMediaType,
  parseIdempotencyKey,
  parseUploadText,
  prepareBundle,
  readCappedBody,
  requestFingerprint,
} from "./ingest"
import { consumeReadAllowance, consumeUploadAllowance } from "./limits"
import { assertPurposeAllowed, resolveExpiry } from "./policy"
import { findByIdempotencyKey, inTenant, listExportRows, loadExportWithGrants, toRecord, type ExportRow } from "./store"
import { nameGrants, sealContextFor, summarise } from "./view"
import { validationError } from "@vindcom/platform-core/http/api-error"

const ListScope = z.enum(["mine", "shared", "all"]).default("mine")
const UNIQUE_VIOLATION = "23505"

function requireUser(ctx: ExportRequestContext): string {
  if (!ctx.actor.userId) throw new ApiError(403, "Your account is not provisioned in this console")
  return ctx.actor.userId
}

function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error
  while (current && typeof current === "object") {
    if ((current as { code?: unknown }).code === UNIQUE_VIOLATION) return true
    current = (current as { cause?: unknown }).cause
  }
  return false
}

async function buildScanner(ctx: ExportRequestContext): Promise<TextScanner> {
  const community = communitySecretScanner(ctx.policy.secretHandling)
  if (!ctx.edition.dataProtection) return community
  const enterprise = await loadEnterpriseScanner(ctx.auth.tenantId, ctx.policy.secretHandling)
  return enterprise ? composeScanners([community, enterprise]) : community
}

function uploadResult(row: ExportRow, replayed: boolean): SessionExportApi.Receipt {
  if (row.contentSha256 === null) throw new Error("Session export has no content digest")
  return {
    id: row.id,
    expiresAt: row.expiresAt.toISOString(),
    contentSha256: row.contentSha256,
    redactionCounts: row.redactionCounts,
    injectionSuspected: row.injectionSuspected,
    replayed,
  }
}

async function replayOrConflict(
  ctx: ExportRequestContext,
  ownerUserId: string,
  key: string,
  fingerprint: string,
): Promise<ReturnType<typeof uploadResult> | null> {
  const existing = await inTenant(ctx.auth.tenantId, (tx) =>
    findByIdempotencyKey(tx, ctx.auth.tenantId, ownerUserId, key),
  )
  if (!existing) return null
  if (existing.requestSha256 !== fingerprint) {
    await record(ctx, "upload_blocked", 409, existing.id, { reason: "idempotency_key_reused" })
    throw new ApiError(409, "This Idempotency-Key was already used with a different bundle", "idempotency_key_reused")
  }
  await record(ctx, "upload_replayed", 200, existing.id)
  return uploadResult(existing, true)
}

async function auditedStep<T>(ctx: ExportRequestContext, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof ApiError && error.status !== 429) {
      await record(ctx, "upload_blocked", error.status, undefined, { reason: error.code ?? "invalid_bundle" })
    }
    throw error
  }
}

export async function uploadExport(
  ctx: ExportRequestContext,
): Promise<{ status: 200 | 201; data: SessionExportApi.Receipt }> {
  const ownerUserId = requireUser(ctx)
  if (!ctx.policy.enabled) {
    await record(ctx, "upload_blocked", 403, undefined, { reason: "disabled" })
    throw new ApiError(403, "Session exports are disabled by your administrator", "session_exports_disabled")
  }
  await guardRateLimit(ctx, "upload", () => consumeUploadAllowance(ctx.auth.tenantId, ownerUserId))

  const { key, text } = await auditedStep(ctx, async () => {
    assertUploadMediaType(ctx.request)
    const idempotencyKey = parseIdempotencyKey(ctx.request)
    return { key: idempotencyKey, text: await readCappedBody(ctx.request, ctx.policy.maxBundleBytes) }
  })
  const fingerprint = await requestFingerprint(text)
  if (key) {
    const replay = await replayOrConflict(ctx, ownerUserId, key, fingerprint)
    if (replay) return { status: 200, data: replay }
  }

  const prepared = await auditedStep(ctx, async () => {
    const upload = parseUploadText(text)
    assertPurposeAllowed(ctx.policy, upload.share.purpose)
    const expiresAt = resolveExpiry(ctx.policy, upload.share.purpose, upload.share.ttlDays, ctx.now)
    const grants = await resolveGrants({
      tenantId: ctx.auth.tenantId,
      ownerUserId,
      purpose: upload.share.purpose,
      audience: upload.share.audience,
      policy: ctx.policy,
    })
    const bundle = await prepareBundle(upload.bundle, ctx.policy, await buildScanner(ctx))
    return { upload, expiresAt, grants, bundle }
  })

  const exportId = randomUUID()
  const sealed = await sealExport(
    {
      tenantId: ctx.auth.tenantId,
      exportId,
      ownerUserId,
      formatVersion: SessionExport.VERSION,
      contentSha256: prepared.bundle.contentSha256,
    },
    prepared.bundle.bundle.session.title,
    prepared.bundle.canonical,
  )
  const { bundle } = prepared.bundle
  try {
    const row = await inTenant(ctx.auth.tenantId, async (tx) => {
      const [inserted] = await tx
        .insert(sessionExportTable)
        .values({
          id: exportId,
          tenantId: ctx.auth.tenantId,
          ownerUserId,
          origin: "engine",
          purpose: prepared.upload.share.purpose,
          titleEnc: sealed.titleEnc,
          tag: bundle.tag ?? null,
          formatVersion: SessionExport.VERSION,
          contentEnc: sealed.contentEnc,
          contentSha256: prepared.bundle.contentSha256,
          bundleBytes: new TextEncoder().encode(prepared.bundle.canonical).length,
          messageCount: bundle.stats.messages,
          partCount: bundle.stats.parts,
          toolCallCount: bundle.stats.toolCalls,
          diffCount: bundle.stats.diffs,
          producerSurface: bundle.producer.surface,
          producerVersion: bundle.producer.engineVersion,
          redactionCounts: { ...prepared.bundle.redactionCounts },
          injectionSuspected: prepared.bundle.injectionTypes.length > 0,
          injectionTypes: [...prepared.bundle.injectionTypes],
          idempotencyKey: key,
          requestSha256: fingerprint,
          expiresAt: prepared.expiresAt,
        })
        .returning()
      if (!inserted) throw new Error("Session export was not stored")
      await replaceGrants(tx, ctx.auth.tenantId, exportId, prepared.grants)
      return inserted
    })
    await record(ctx, "upload", 201, row.id, {
      purpose: row.purpose,
      bytes: row.bundleBytes,
      redactionCounts: row.redactionCounts,
      injectionSuspected: row.injectionSuspected,
      grantCount: prepared.grants.length,
    })
    return { status: 201, data: uploadResult(row, false) }
  } catch (error) {
    if (key && isUniqueViolation(error)) {
      const replay = await replayOrConflict(ctx, ownerUserId, key, fingerprint)
      if (replay) return { status: 200, data: replay }
    }
    throw error
  }
}

export async function listExports(ctx: ExportRequestContext, rawScope: string | null) {
  const parsed = ListScope.safeParse(rawScope ?? undefined)
  if (!parsed.success) throw validationError("scope", "Must be mine, shared or all")
  const scope = parsed.data
  if (scope === "all" && !ctx.actor.isAdmin) {
    await record(ctx, "denied", 403, undefined, { attempted: "list_all" })
    throw new ApiError(403, "Only administrators can list every session export")
  }
  const { rows, grants } = await listExportRows(ctx.actor, scope)
  const summaries = await summarise({
    actor: ctx.actor,
    rows,
    grants,
    policy: ctx.policy,
    enterprise: ctx.edition.enterprise,
    now: ctx.now,
  })
  const visible = summaries.filter((summary) => summary.permissions.via !== null)
  await record(ctx, "list", 200, undefined, { scope, count: visible.length })
  return visible
}

export async function getExportDetail(ctx: ExportRequestContext, rawId: string | undefined) {
  const exportId = parseExportId(rawId)
  const loaded = await loadExportWithGrants(ctx.auth.tenantId, exportId)
  if (!loaded) return denyAsNotFound(ctx, "view", exportId)
  const decision = canAccessExport(ctx.actor, toRecord(loaded.row), loaded.grants, "view", ctx.policy, ctx.now)
  if (!decision.allowed) return denyAsNotFound(ctx, "view", exportId)

  const [summary] = await summarise({
    actor: ctx.actor,
    rows: [loaded.row],
    grants: loaded.grants,
    policy: ctx.policy,
    enterprise: ctx.edition.enterprise,
    now: ctx.now,
  })
  if (!summary) return denyAsNotFound(ctx, "view", exportId)
  const manager = summary.permissions.accessLog
  const [grants, accessLog] = manager
    ? await Promise.all([nameGrants(ctx.auth.tenantId, loaded.grants), loadAccessLog(ctx.auth.tenantId, exportId)])
    : [[], []]
  await record(ctx, "view", 200, exportId, { via: decision.via })
  return {
    ...summary,
    formatVersion: loaded.row.formatVersion,
    contentSha256: loaded.row.contentSha256,
    injectionTypes: loaded.row.injectionTypes,
    legalHoldSetAt: loaded.row.legalHoldSetAt?.toISOString() ?? null,
    grants,
    accessLog,
  }
}

export async function readExportContent(ctx: ExportRequestContext, rawId: string | undefined) {
  const exportId = parseExportId(rawId)
  const subject = ctx.actor.userId ?? ctx.auth.userId
  await guardRateLimit(ctx, "read_content", () => consumeReadAllowance(ctx.auth.tenantId, subject), exportId)

  const loaded = await loadExportWithGrants(ctx.auth.tenantId, exportId)
  if (!loaded || loaded.row.contentEnc === null) return denyAsNotFound(ctx, "view", exportId)
  const decision = canAccessExport(ctx.actor, toRecord(loaded.row), loaded.grants, "read_content", ctx.policy, ctx.now)
  if (!decision.allowed) return denyAsNotFound(ctx, "view", exportId)

  const canonical = await openContent(loaded.row.contentEnc, sealContextFor(loaded.row))
  if ((await Jcs.sha256Hex(canonical)) !== loaded.row.contentSha256) {
    throw new Error("Session export content digest mismatch")
  }
  await record(ctx, "read_content", 200, exportId, { via: decision.via, purpose: loaded.row.purpose })
  return {
    id: exportId,
    contentSha256: loaded.row.contentSha256,
    bundle: SessionExport.Bundle.parse(JSON.parse(canonical)),
  }
}
