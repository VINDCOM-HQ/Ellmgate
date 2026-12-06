import { nowMs } from "@vindcom/admin-console-core/clock"
import { and, eq, inArray, or } from "drizzle-orm"
import { isIP } from "node:net"
import { db, withTenantDbTransaction } from "#db"
import { integrationAccessKeyTable, llmConfigTable, mcpServerTable, roleTable, tenantTable, userTable } from "#schema"
import {
  INTEGRATION_AUTH_SOURCE,
  INTEGRATION_IDP_PREFIX,
  isIntegrationServiceUser,
} from "#lib/server/integration-service-user.ts"
import { ApiError } from "#lib/server/api-utils.ts"
import { CredentialStateStore } from "#lib/server/credential-state-store.ts"
import { encryptTenantField, readTenantField } from "#lib/server/secret-fields.ts"
import { mcpCredentialModeIsHeadlessCapable } from "@vindcom/platform-core/schemas/mcp-server"
import { validationError } from "@vindcom/platform-core/http/api-error"

const TOKEN_PREFIX = "igk_"
const TOKEN_BYTE_LENGTH = 64

export function integrationTokenPrefix(): string {
  return TOKEN_PREFIX
}

export async function hashIntegrationToken(token: string): Promise<string> {
  const hashBuffer = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
}

export async function generateIntegrationPlaintextToken(): Promise<string> {
  const tokenBytes = new Uint8Array(TOKEN_BYTE_LENGTH)
  crypto.getRandomValues(tokenBytes)
  const hex = Array.from(tokenBytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
  return `${TOKEN_PREFIX}${hex}`
}

type TenantTransaction = Parameters<Parameters<typeof withTenantDbTransaction>[1]>[0]

function sanitizeLabelForEmail(label: string): string {
  const normalized = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
  return normalized.length > 0 ? normalized : "integration"
}

export function syntheticIntegrationEmail(params: { tenantSlug: string; keyId: string; label: string }): string {
  const local = sanitizeLabelForEmail(params.label)
  const discriminator = params.keyId.replace(/-/g, "").slice(0, 8)
  return `${local}-${discriminator}@${params.tenantSlug}.integration.internal`
}

export async function createSyntheticIntegrationUser(
  tx: TenantTransaction,
  params: {
    tenantId: string
    keyId: string
    label: string
  },
): Promise<string> {
  const [tenant] = await tx
    .select({ slug: tenantTable.slug })
    .from(tenantTable)
    .where(eq(tenantTable.id, params.tenantId))
    .limit(1)

  const idpRef = `${INTEGRATION_IDP_PREFIX}${params.keyId}`
  const email = syntheticIntegrationEmail({
    tenantSlug: tenant?.slug ?? "tenant",
    keyId: params.keyId,
    label: params.label,
  })

  const [user] = await tx
    .insert(userTable)
    .values({
      tenantId: params.tenantId,
      entraObjectId: idpRef,
      idpUserId: idpRef,
      email,
      displayName: `Integration: ${params.label}`,
      authSource: INTEGRATION_AUTH_SOURCE,
      enabled: true,
    })
    .returning({ id: userTable.id })

  return user!.id
}

export async function disableSyntheticIntegrationUser(actingUserId: string): Promise<void> {
  await revokeIntegrationKeyActingUser(actingUserId)
}

export async function assertAssignableHumanUser(tenantId: string, userId: string): Promise<void> {
  const [user] = await db()
    .select({
      id: userTable.id,
      enabled: userTable.enabled,
      idpUserId: userTable.idpUserId,
    })
    .from(userTable)
    .where(and(eq(userTable.id, userId), eq(userTable.tenantId, tenantId)))
    .limit(1)

  if (!user) {
    throw new ApiError(404, "user not found")
  }
  if (!user.enabled) {
    throw validationError("userId", "The user is disabled")
  }
  if (isIntegrationServiceUser(user)) {
    throw validationError("userId", "A key cannot be assigned to a service account")
  }
}

export async function revokeIntegrationKeyActingUser(actingUserId: string): Promise<void> {
  const [user] = await db()
    .select({ idpUserId: userTable.idpUserId })
    .from(userTable)
    .where(eq(userTable.id, actingUserId))
    .limit(1)

  if (user && isIntegrationServiceUser(user)) {
    await db()
      .update(userTable)
      .set({ enabled: false, ...CredentialStateStore.bump() })
      .where(eq(userTable.id, actingUserId))
  }
}

export type AssignedUserSummary = {
  id: string
  email: string
  displayName: string
}

export async function loadAssignedUserSummaries(userIds: readonly string[]): Promise<Map<string, AssignedUserSummary>> {
  if (userIds.length === 0) {
    return new Map()
  }
  const rows = await db()
    .select({
      id: userTable.id,
      email: userTable.email,
      displayName: userTable.displayName,
    })
    .from(userTable)
    .where(inArray(userTable.id, [...userIds]))

  return new Map(rows.map((row) => [row.id, row]))
}

export function enrichIntegrationKeyInfo(row: IntegrationKeyRecord, assignedUsers: Map<string, AssignedUserSummary>) {
  const base = toIntegrationKeyInfo(row)
  const assignedUserId = row.assignedUserId ?? null
  return {
    ...base,
    assignedUser: assignedUserId ? (assignedUsers.get(assignedUserId) ?? null) : null,
  }
}

export type IntegrationKeyRecord = typeof integrationAccessKeyTable.$inferSelect

const integrationModelRef = /^[a-z0-9_-]+:[^:,\u0000-\u001f\u007f]+$/

export function integrationKeyAllowedModelIdsAreValid(row: IntegrationKeyRecord): boolean {
  return Array.isArray(row.allowedModelIds) && row.allowedModelIds.every((modelId) => integrationModelRef.test(modelId))
}

export async function listActivatableMcpServerNames(tenantId: string): Promise<string[]> {
  const rows = await withTenantDbTransaction(tenantId, async (tx) =>
    tx
      .select({ name: mcpServerTable.name, credentialMode: mcpServerTable.credentialMode })
      .from(mcpServerTable)
      .where(and(eq(mcpServerTable.tenantId, tenantId), eq(mcpServerTable.enabled, true))),
  )
  return rows
    .filter((row) => mcpCredentialModeIsHeadlessCapable(row.credentialMode))
    .map((row) => row.name)
    .sort((left, right) => left.localeCompare(right))
}

export interface SelectableModel {
  readonly ref: string
  readonly providerId: string
  readonly modelId: string
  readonly allowedRoleIds: string[]
}

export async function listSelectableModels(tenantId: string): Promise<SelectableModel[]> {
  const rows = await withTenantDbTransaction(tenantId, async (tx) =>
    tx
      .select({
        providerId: llmConfigTable.providerId,
        modelId: llmConfigTable.modelId,
        allowedRoleIds: llmConfigTable.allowedRoleIds,
      })
      .from(llmConfigTable)
      .where(
        and(
          eq(llmConfigTable.tenantId, tenantId),
          eq(llmConfigTable.enabled, true),
          eq(llmConfigTable.modelType, "llm"),
        ),
      ),
  )
  return rows
    .map((row) => ({
      ref: `${row.providerId}:${row.modelId}`,
      providerId: row.providerId,
      modelId: row.modelId,
      allowedRoleIds: row.allowedRoleIds ?? [],
    }))
    .sort((left, right) => left.ref.localeCompare(right.ref))
}

export async function assertActivatableMcpServerNames(tenantId: string, names: string[]): Promise<void> {
  const unique = [...new Set(names.map((name) => name.trim()).filter((name) => name.length > 0))]
  if (unique.length === 0) {
    return
  }
  const rows = await withTenantDbTransaction(tenantId, async (tx) =>
    tx
      .select({ name: mcpServerTable.name, credentialMode: mcpServerTable.credentialMode })
      .from(mcpServerTable)
      .where(and(eq(mcpServerTable.tenantId, tenantId), inArray(mcpServerTable.name, unique))),
  )
  const modeByName = new Map(rows.map((row) => [row.name, row.credentialMode]))
  for (const name of unique) {
    const mode = modeByName.get(name)
    const path = `mcpServerNames.${names.findIndex((candidate) => candidate.trim() === name)}`
    if (!mode) {
      throw validationError(path, "No MCP server has this name")
    }
    if (!mcpCredentialModeIsHeadlessCapable(mode)) {
      throw validationError(path, "This MCP server needs each person to sign in, so an integration key cannot use it")
    }
  }
}

export async function resolveConfiguredIntegrationTenantId(): Promise<string> {
  const [row] = await db()
    .select({ id: tenantTable.id })
    .from(tenantTable)
    .where(and(eq(tenantTable.isDeploymentTenant, true), eq(tenantTable.enabled, true)))
    .limit(1)
  if (!row) {
    throw new ApiError(503, "configured deployment tenant is unavailable")
  }
  return row.id
}

export function rotationReceiptIsPurgeable(row: {
  rotationReceiptTokenEnc: string | null
  rotationReceiptExpiresAt: Date | null
}): boolean {
  if (!row.rotationReceiptTokenEnc) {
    return false
  }
  if (!row.rotationReceiptExpiresAt) {
    return true
  }
  return row.rotationReceiptExpiresAt.getTime() <= nowMs()
}

export async function purgeExpiredRotationReceipt(row: {
  id: string
  tenantId: string
  rotationReceiptTokenEnc: string | null
  rotationReceiptExpiresAt: Date | null
}): Promise<void> {
  if (!rotationReceiptIsPurgeable(row)) {
    return
  }
  await withTenantDbTransaction(row.tenantId, async (tx) => {
    await tx
      .update(integrationAccessKeyTable)
      .set({
        rotationReceiptIdempotencyKey: null,
        rotationReceiptOverlapSeconds: null,
        rotationReceiptTokenEnc: null,
        rotationReceiptExpiresAt: null,
      })
      .where(and(eq(integrationAccessKeyTable.id, row.id), eq(integrationAccessKeyTable.tenantId, row.tenantId)))
  })
}

export async function findIntegrationKeyByHash(
  tokenHash: string,
  tenantId: string,
): Promise<IntegrationKeyRecord | null> {
  return withTenantDbTransaction(tenantId, async (tx) => {
    const [row] = await tx
      .select()
      .from(integrationAccessKeyTable)
      .where(
        and(
          or(
            eq(integrationAccessKeyTable.tokenHash, tokenHash),
            eq(integrationAccessKeyTable.previousTokenHash, tokenHash),
          ),
          eq(integrationAccessKeyTable.tenantId, tenantId),
        ),
      )
      .limit(1)
    return row ?? null
  })
}

export async function integrationKeyHasEnabledAssignedUser(row: IntegrationKeyRecord): Promise<boolean> {
  if (row.assignedUserId && row.actingUserId !== row.assignedUserId) {
    return false
  }

  const subjectId = row.assignedUserId ?? row.actingUserId
  const subject = await withTenantDbTransaction(row.tenantId, async (tx) => {
    const [value] = await tx
      .select({ id: userTable.id, idpUserId: userTable.idpUserId })
      .from(userTable)
      .innerJoin(tenantTable, eq(tenantTable.id, userTable.tenantId))
      .where(
        and(
          eq(userTable.id, subjectId),
          eq(userTable.tenantId, row.tenantId),
          eq(userTable.enabled, true),
          eq(tenantTable.enabled, true),
        ),
      )
      .limit(1)
    return value
  })

  if (!subject) return false
  return row.assignedUserId ? !isIntegrationServiceUser(subject) : isIntegrationServiceUser(subject)
}

export async function integrationKeyAssignedPersonDisabled(row: IntegrationKeyRecord): Promise<boolean> {
  const assignedUserId = row.assignedUserId
  if (!assignedUserId || row.actingUserId !== assignedUserId) return false
  const person = await withTenantDbTransaction(row.tenantId, async (tx) => {
    const [value] = await tx
      .select({ id: userTable.id, idpUserId: userTable.idpUserId, enabled: userTable.enabled })
      .from(userTable)
      .where(and(eq(userTable.id, assignedUserId), eq(userTable.tenantId, row.tenantId)))
      .limit(1)
    return value
  })
  return person !== undefined && !person.enabled && !isIntegrationServiceUser(person)
}

export async function integrationKeyRolesBelongToTenant(row: IntegrationKeyRecord): Promise<boolean> {
  if (!Array.isArray(row.roleIds) || row.roleIds.length === 0) {
    return false
  }

  const roleIds = [...new Set(row.roleIds)]
  const rows = await withTenantDbTransaction(row.tenantId, (tx) =>
    tx
      .select({ id: roleTable.id })
      .from(roleTable)
      .where(and(eq(roleTable.tenantId, row.tenantId), inArray(roleTable.id, roleIds))),
  )

  return rows.length === roleIds.length
}

export async function rotateIntegrationKeyToken(params: {
  keyId: string
  tenantId: string
  overlapSeconds?: number
}): Promise<{ row: IntegrationKeyRecord; plaintextToken: string }> {
  const plaintextToken = await generateIntegrationPlaintextToken()
  const tokenHash = await hashIntegrationToken(plaintextToken)

  return withTenantDbTransaction(params.tenantId, async (tx) => {
    const [existing] = await tx
      .select()
      .from(integrationAccessKeyTable)
      .where(
        and(eq(integrationAccessKeyTable.id, params.keyId), eq(integrationAccessKeyTable.tenantId, params.tenantId)),
      )
      .limit(1)
      .for("update")

    if (!existing) {
      throw new ApiError(404, "integration access key not found")
    }
    if (existing.revoked) {
      throw new ApiError(409, "cannot rotate a revoked integration access key")
    }

    const overlapSeconds = params.overlapSeconds ?? 0
    if (overlapSeconds > 0 && existing.previousTokenExpiresAt && existing.previousTokenExpiresAt.getTime() > nowMs()) {
      throw new ApiError(409, "cannot rotate while a previous token overlap is active")
    }
    const previousTokenExpiresAt = overlapSeconds > 0 ? new Date(nowMs() + overlapSeconds * 1000) : null
    const [row] = await tx
      .update(integrationAccessKeyTable)
      .set({
        tokenHash,
        previousTokenHash: previousTokenExpiresAt ? existing.tokenHash : null,
        previousTokenExpiresAt,
        rotatedAt: new Date(nowMs()),
        rotationReceiptIdempotencyKey: null,
        rotationReceiptOverlapSeconds: null,
        rotationReceiptTokenEnc: null,
        rotationReceiptExpiresAt: null,
      })
      .where(
        and(
          eq(integrationAccessKeyTable.id, params.keyId),
          eq(integrationAccessKeyTable.tenantId, params.tenantId),
          eq(integrationAccessKeyTable.revoked, false),
        ),
      )
      .returning()

    if (!row) {
      throw new ApiError(409, "cannot rotate a revoked integration access key")
    }

    return { row, plaintextToken }
  })
}

function selfRotationKeyNotFound(): ApiError {
  return new ApiError(404, "integration access key not found", "not_found")
}

function selfRotationNotEnabled(): ApiError {
  return new ApiError(403, "self rotation is not enabled for this credential", "forbidden")
}

export async function rotateIntegrationKeyTokenByCurrentHash(params: {
  tokenHash: string
  tenantId: string
  overlapSeconds: number
  idempotencyKey: string
}): Promise<{ row: IntegrationKeyRecord; plaintextToken: string; replayed: boolean }> {
  if (!Number.isInteger(params.overlapSeconds) || params.overlapSeconds < 1 || params.overlapSeconds > 86_400) {
    throw validationError("overlapSeconds", "Must be an integer between 1 and 86400")
  }
  const plaintextToken = await generateIntegrationPlaintextToken()
  const nextTokenHash = await hashIntegrationToken(plaintextToken)
  return withTenantDbTransaction(params.tenantId, async (tx) => {
    const [existing] = await tx
      .select()
      .from(integrationAccessKeyTable)
      .where(
        and(
          or(
            eq(integrationAccessKeyTable.tokenHash, params.tokenHash),
            eq(integrationAccessKeyTable.previousTokenHash, params.tokenHash),
          ),
          eq(integrationAccessKeyTable.tenantId, params.tenantId),
        ),
      )
      .limit(1)
      .for("update")
    if (!existing || !integrationKeyIsUsable(existing)) throw selfRotationKeyNotFound()
    if (!existing.selfRotationEnabled) throw selfRotationNotEnabled()
    if (integrationKeyMayReplayRotationReceipt(existing, params.tokenHash, params.idempotencyKey)) {
      if (existing.rotationReceiptOverlapSeconds !== params.overlapSeconds) {
        throw new ApiError(
          409,
          "This Idempotency-Key was already used for a different rotation",
          "idempotency_key_reused",
        )
      }
      const receipt = await readTenantField<{ token: string }>(
        existing.rotationReceiptTokenEnc,
        params.tenantId,
        {
          token: "",
        },
        "integration_access_key.rotation_receipt_token",
      )
      if (receipt.token.startsWith(TOKEN_PREFIX))
        return { row: existing, plaintextToken: receipt.token, replayed: true }
      throw new ApiError(409, "rotation receipt is invalid")
    }
    if (existing.tokenHash !== params.tokenHash) throw selfRotationNotEnabled()
    if (
      params.overlapSeconds > 0 &&
      existing.previousTokenExpiresAt &&
      existing.previousTokenExpiresAt.getTime() > nowMs()
    ) {
      throw new ApiError(409, "cannot rotate while a previous token overlap is active")
    }

    const previousTokenExpiresAt = params.overlapSeconds > 0 ? new Date(nowMs() + params.overlapSeconds * 1000) : null
    const receiptTokenEnc = await encryptTenantField(
      { token: plaintextToken },
      params.tenantId,
      "integration_access_key.rotation_receipt_token",
    )
    const [row] = await tx
      .update(integrationAccessKeyTable)
      .set({
        tokenHash: nextTokenHash,
        previousTokenHash: previousTokenExpiresAt ? existing.tokenHash : null,
        previousTokenExpiresAt,
        rotatedAt: new Date(nowMs()),
        rotationReceiptIdempotencyKey: params.idempotencyKey,
        rotationReceiptOverlapSeconds: params.overlapSeconds,
        rotationReceiptTokenEnc: receiptTokenEnc,
        rotationReceiptExpiresAt: previousTokenExpiresAt,
      })
      .where(
        and(eq(integrationAccessKeyTable.id, existing.id), eq(integrationAccessKeyTable.tokenHash, params.tokenHash)),
      )
      .returning()
    if (!row) throw selfRotationKeyNotFound()
    return { row, plaintextToken, replayed: false }
  })
}

export function integrationKeyMayReplayRotationReceipt(
  row: IntegrationKeyRecord,
  tokenHash: string,
  idempotencyKey: string,
): boolean {
  const predecessorIsLive =
    row.previousTokenHash === tokenHash && row.previousTokenExpiresAt && row.previousTokenExpiresAt.getTime() > nowMs()
  return Boolean(
    !row.revoked &&
      row.rotationReceiptIdempotencyKey === idempotencyKey &&
      row.rotationReceiptTokenEnc &&
      row.rotationReceiptExpiresAt &&
      row.rotationReceiptExpiresAt.getTime() > nowMs() &&
      (row.tokenHash === tokenHash || predecessorIsLive),
  )
}

export async function getIntegrationKeyRotationDueByCurrentHash(params: {
  tokenHash: string
  tenantId: string
}): Promise<{ dueAt: Date | null; due: boolean }> {
  return withTenantDbTransaction(params.tenantId, async (tx) => {
    const [row] = await tx
      .select()
      .from(integrationAccessKeyTable)
      .where(
        and(
          eq(integrationAccessKeyTable.tokenHash, params.tokenHash),
          eq(integrationAccessKeyTable.tenantId, params.tenantId),
        ),
      )
      .limit(1)
    if (!row || !integrationKeyIsUsable(row)) throw selfRotationKeyNotFound()
    if (!row.selfRotationEnabled) throw selfRotationNotEnabled()
    if (!row.rotationIntervalHours) return { dueAt: null, due: false }
    const base = (row.rotatedAt ?? row.createdAt).getTime()
    const dueAt = new Date(base + row.rotationIntervalHours * 60 * 60 * 1000)
    return { dueAt, due: dueAt.getTime() <= nowMs() }
  })
}

export function integrationKeyIsUsable(row: IntegrationKeyRecord): boolean {
  if (row.revoked) return false
  if (row.expiresAt) {
    const expiresAt = new Date(row.expiresAt).getTime()
    if (!Number.isFinite(expiresAt) || expiresAt <= nowMs()) return false
  }
  return true
}

export function integrationKeyTokenIsUsable(row: IntegrationKeyRecord, tokenHash: string): boolean {
  if (!integrationKeyIsUsable(row)) return false
  if (row.tokenHash === tokenHash) return true
  if (row.previousTokenHash !== tokenHash || !row.previousTokenExpiresAt) return false
  const previousExpiresAt = new Date(row.previousTokenExpiresAt).getTime()
  return Number.isFinite(previousExpiresAt) && previousExpiresAt > nowMs()
}

export function toIntegrationKeyInfo(row: IntegrationKeyRecord) {
  return {
    id: row.id,
    tenantId: row.tenantId,
    actingUserId: row.actingUserId,
    assignedUserId: row.assignedUserId ?? null,
    agentRegistrationId: row.agentRegistrationId,
    label: row.label,
    roleIds: row.roleIds,
    allowedModelIds: row.allowedModelIds,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    revoked: row.revoked,
    ipAllowlist: row.ipAllowlist,
    rateLimitRpm: row.rateLimitRpm,
    createdBy: row.createdBy,
    createdByEmail: row.createdByEmail,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    rotatedAt: row.rotatedAt?.toISOString() ?? null,
    previousTokenExpiresAt: row.previousTokenExpiresAt?.toISOString() ?? null,
    selfRotationEnabled: row.selfRotationEnabled,
    rotationIntervalHours: row.rotationIntervalHours,
    mcpServerNames: row.mcpServerNames ?? [],
    allowClientDeclaredTools: row.allowClientDeclaredTools ?? false,
    plantCanaryTokens: row.plantCanaryTokens ?? true,
  }
}

export function isValidIpAllowlistEntry(entry: string): boolean {
  const trimmed = entry.trim()
  if (trimmed.length === 0 || trimmed.includes("%")) return false
  if (trimmed.includes("/")) {
    const parts = trimmed.split("/")
    if (parts.length !== 2) return false
    const [hostPart, prefixPart] = parts
    if (!hostPart || !prefixPart || !/^\d{1,3}$/.test(prefixPart)) return false
    const family = isIP(hostPart)
    if (family === 0) return false
    const prefix = Number.parseInt(prefixPart, 10)
    return prefix >= 0 && prefix <= (family === 4 ? 32 : 128)
  }
  return isIP(trimmed) !== 0
}

export function assertValidIpAllowlist(entries: readonly string[]): void {
  for (const entry of entries) {
    if (!isValidIpAllowlistEntry(entry)) {
      throw validationError("ipAllowlist", "Each entry must be an IP address or CIDR range")
    }
  }
}
