import { integrationKeyToolChanges, applyIntegrationKeyToolChanges } from "#lib/server/integration-key-tool-changes.ts"
import { nowMs } from "@vindcom/admin-console-core/clock"
import { z } from "zod"
import { and, eq } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { integrationAccessKeyTable } from "#schema"
import { requireRole } from "#lib/server/auth.ts"
import { requireCanaryPlantingAuthority } from "#lib/server/integration-key-canary-authority.ts"
import { handleError, parseBody, parseInput, ApiError } from "#lib/server/api-utils.ts"
import { recordCredentialChange } from "#lib/server/console-change.ts"
import { IntegrationAccessKey } from "@vindcom/platform-core/schemas/integration-access-key"
import {
  disableSyntheticIntegrationUser,
  enrichIntegrationKeyInfo,
  integrationKeyMetadataColumns,
  loadAssignedUserSummaries,
  assertAssignableHumanUser,
  assertValidIpAllowlist,
  assertActivatableMcpServerNames,
} from "#lib/server/integration-access-key.ts"
import {
  clearIntegrationAgentHeartbeat,
  updateIntegrationAgentHostname,
  updateIntegrationAgentUserId,
} from "#lib/server/integration-service-user.ts"
import { IntegrationKeyRoles } from "#lib/server/integration-key-roles.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import type { RequestHandler } from "./$types"

const KeyId = z.string().uuid()

const REVOKED_KEY_VALUES = {
  revoked: true,
  rotationReceiptIdempotencyKey: null,
  rotationReceiptOverlapSeconds: null,
  rotationReceiptTokenEnc: null,
  rotationReceiptExpiresAt: null,
} as const

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, ["manage_ai", "view_configuration"])
    const id = parseInput(KeyId, params.id)
    const [row] = await withTenantDbTransaction(auth.tenantId, (tx) =>
      tx
        .select(integrationKeyMetadataColumns)
        .from(integrationAccessKeyTable)
        .where(and(eq(integrationAccessKeyTable.id, id), eq(integrationAccessKeyTable.tenantId, auth.tenantId)))
        .limit(1),
    )
    if (!row) {
      throw new ApiError(404, "integration access key not found")
    }
    const assignedUsers = await loadAssignedUserSummaries(row.assignedUserId ? [row.assignedUserId] : [])
    return Response.json({ data: enrichIntegrationKeyInfo(row, assignedUsers) })
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const id = parseInput(KeyId, params.id)
    const body = await parseBody(request, IntegrationAccessKey.Update.extend({ toolRules: integrationKeyToolChanges.optional() }).strict())
    if (body.plantCanaryTokens !== undefined) {
      await requireLicenseFeature(auth.tenantId, "basicSecretScanning")
    }

    const updated = await withTenantDbTransaction(auth.tenantId, async (tx) => {
      const [existing] = await tx
        .select()
        .from(integrationAccessKeyTable)
        .where(and(eq(integrationAccessKeyTable.id, id), eq(integrationAccessKeyTable.tenantId, auth.tenantId)))
        .limit(1)
        .for("update")
      if (!existing) {
        throw new ApiError(404, "integration access key not found")
      }
      if (existing.revoked) {
        throw new ApiError(409, "cannot update a revoked integration access key")
      }
      if (existing.approvalId) {
        throw new ApiError(409, "self-issued keys use their approved settings")
      }
      await requireCanaryPlantingAuthority(request, existing.plantCanaryTokens, body.plantCanaryTokens)

      if (body.roleIds) {
        await IntegrationKeyRoles.assertAssignable(auth.tenantId, body.roleIds)
      }

      if (body.assignedUserId) {
        if (existing.serviceAccountId) throw new ApiError(409, "service account keys cannot be reassigned")
        await assertAssignableHumanUser(auth.tenantId, body.assignedUserId)
      }

      if (body.mcpServerNames) {
        await assertActivatableMcpServerNames(auth.tenantId, body.mcpServerNames)
      }
      if (body.ipAllowlist) {
        assertValidIpAllowlist(body.ipAllowlist)
      }

      const expiresAt =
        body.expiresInHours === undefined
          ? existing.expiresAt
          : body.expiresInHours === null
            ? null
            : new Date(nowMs() + body.expiresInHours * 60 * 60 * 1000)

      const nextAssignedUserId = body.assignedUserId ?? existing.assignedUserId
      const nextActingUserId = body.assignedUserId ?? existing.actingUserId

      const [row] = await tx
        .update(integrationAccessKeyTable)
        .set({
          label: body.label ?? existing.label,
          assignedUserId: nextAssignedUserId,
          actingUserId: nextActingUserId,
          roleIds: body.roleIds ?? existing.roleIds,
          allowedModelIds: body.allowedModelIds ?? existing.allowedModelIds,
          expiresAt,
          ipAllowlist: body.ipAllowlist ?? existing.ipAllowlist,
          rateLimitRpm: body.rateLimitRpm === undefined ? existing.rateLimitRpm : body.rateLimitRpm,
          selfRotationEnabled:
            body.selfRotationEnabled === undefined ? existing.selfRotationEnabled : body.selfRotationEnabled,
          rotationIntervalHours:
            body.rotationIntervalHours === undefined ? existing.rotationIntervalHours : body.rotationIntervalHours,
          mcpServerNames: body.mcpServerNames ?? existing.mcpServerNames,
          clientExecutionRules: body.clientExecutionRules ?? existing.clientExecutionRules,
          allowClientDeclaredTools:
            body.allowClientDeclaredTools === undefined
              ? existing.allowClientDeclaredTools
              : body.allowClientDeclaredTools,
          plantCanaryTokens: body.plantCanaryTokens ?? existing.plantCanaryTokens,
        })
        .where(and(eq(integrationAccessKeyTable.id, id), eq(integrationAccessKeyTable.tenantId, auth.tenantId)))
        .returning()

      if (body.label && existing.agentRegistrationId) {
        await updateIntegrationAgentHostname(existing.agentRegistrationId, body.label)
      }

      if (body.assignedUserId && existing.agentRegistrationId) {
        await updateIntegrationAgentUserId(existing.agentRegistrationId, body.assignedUserId)
      }

      if (body.assignedUserId && body.assignedUserId !== existing.actingUserId) {
        await disableSyntheticIntegrationUser(existing.actingUserId)
      }

      await applyIntegrationKeyToolChanges(auth, request, id, body.toolRules ?? [])
      await recordCredentialChange(auth, request, 200, { resourceId: row!.id, before: existing, after: row! })
      if (existing.plantCanaryTokens !== row!.plantCanaryTokens) {
        await recordCredentialChange(auth, request, 200, {
          action: "integration_access_key.canary_planting_changed",
          resource: "integration_access_key",
          resourceId: row!.id,
          before: existing,
          after: row!,
          keys: ["plantCanaryTokens"],
        })
      }
      return row!
    })
    const assignedUsers = await loadAssignedUserSummaries(updated.assignedUserId ? [updated.assignedUserId] : [])
    return Response.json({ data: enrichIntegrationKeyInfo(updated, assignedUsers) })
  } catch (e) {
    return handleError(e)
  }
}

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const id = parseInput(KeyId, params.id)
    await withTenantDbTransaction(auth.tenantId, async (tx) => {
      const [row] = await tx
        .select()
        .from(integrationAccessKeyTable)
        .where(and(eq(integrationAccessKeyTable.id, id), eq(integrationAccessKeyTable.tenantId, auth.tenantId)))
        .limit(1)
        .for("update")
      if (!row) {
        throw new ApiError(404, "integration access key not found")
      }

      if (row.revoked) return
      await tx
        .update(integrationAccessKeyTable)
        .set(REVOKED_KEY_VALUES)
        .where(and(eq(integrationAccessKeyTable.id, id), eq(integrationAccessKeyTable.tenantId, auth.tenantId)))
      if (!row.serviceAccountId) await disableSyntheticIntegrationUser(row.actingUserId)
      if (row.agentRegistrationId) await clearIntegrationAgentHeartbeat(row.agentRegistrationId)
      await recordCredentialChange(auth, request, 204, {
        resourceId: row.id,
        before: row,
        after: { ...row, ...REVOKED_KEY_VALUES },
        details: row.serviceAccountId ? { serviceAccountId: row.serviceAccountId } : {},
      })
    })

    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}
