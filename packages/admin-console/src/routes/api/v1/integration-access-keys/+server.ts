import { nowMs } from "@vindcom/admin-console-core/clock"
import { eq, and } from "drizzle-orm"
import { z } from "zod"
import { Page } from "@vindcom/platform-core/http/page"
import { withTenantDbTransaction } from "#db"
import { agentRegistrationTable, integrationAccessKeyTable } from "#schema"
import { requireRole } from "#lib/server/auth.ts"
import {
  CANARY_PLANTING_DEFAULT,
  requireCanaryPlantingAuthority,
} from "#lib/server/integration-key-canary-authority.ts"
import { ApiError, createdResponse, handleError, parseBody, parseInput, validationError } from "#lib/server/api-utils.ts"
import { pageResponse, paginate } from "#lib/server/paginate.ts"
import { recordCredentialChange } from "#lib/server/console-change.ts"
import { IntegrationAccessKey } from "@vindcom/platform-core/schemas/integration-access-key"
import {
  assertAssignableHumanUser,
  assertValidIpAllowlist,
  assertActivatableMcpServerNames,
  createSyntheticIntegrationUser,
  findEnabledIntegrationServiceAccount,
  generateIntegrationPlaintextToken,
  hashIntegrationToken,
  enrichIntegrationKeyInfo,
  integrationKeyMetadataColumns,
  loadAssignedUserSummaries,
  toIntegrationKeyInfo,
} from "#lib/server/integration-access-key.ts"
import { resolveActorUserId } from "#lib/server/actor-user.ts"
import { IntegrationKeyRoles } from "#lib/server/integration-key-roles.ts"
import type { RequestHandler } from "./$types"
import { createdOnce } from "#lib/server/created-once.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"

const ListQuery = z.strictObject({
  includeRevoked: z.enum(["true", "false"]).optional(),
  ...Page.queryShape({ defaultLimit: 100, maxLimit: 500 }),
})

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireRole(request, ["manage_ai", "manage_usage", "view_configuration"])
    const query = parseInput(ListQuery, Object.fromEntries(url.searchParams))
    const includeRevoked = query.includeRevoked === "true"

    const rows = await withTenantDbTransaction(auth.tenantId, (tx) =>
      tx
        .select(integrationKeyMetadataColumns)
        .from(integrationAccessKeyTable)
        .where(
          includeRevoked
            ? eq(integrationAccessKeyTable.tenantId, auth.tenantId)
            : and(eq(integrationAccessKeyTable.tenantId, auth.tenantId), eq(integrationAccessKeyTable.revoked, false)),
        ),
    )
    const page = paginate(rows, query, {
      kind: includeRevoked ? "integration-access-keys:all" : "integration-access-keys:active",
      key: (row) => [-row.createdAt.getTime(), row.id],
    })
    const assignedUserIds = page.data
      .map((row) => row.assignedUserId)
      .filter((id): id is string => typeof id === "string")
    const assignedUsers = await loadAssignedUserSummaries(assignedUserIds)
    return pageResponse({
      data: page.data.map((row) => enrichIntegrationKeyInfo(row, assignedUsers)),
      nextCursor: page.nextCursor,
    })
  } catch (e) {
    return handleError(e)
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const body = await parseBody(request, IntegrationAccessKey.Create.strict())
    if (body.serviceAccountId && body.assignedUserId) {
      throw validationError("serviceAccountId", "Choose either a service account or an assigned user")
    }
    return await createdOnce(
      "integration-access-keys",
      request,
      auth,
      body,
      async () => {
        await IntegrationKeyRoles.assertAssignable(auth.tenantId, body.roleIds)
        if (body.plantCanaryTokens !== undefined) {
          await requireLicenseFeature(auth.tenantId, "basicSecretScanning")
        }
        await requireCanaryPlantingAuthority(request, CANARY_PLANTING_DEFAULT, body.plantCanaryTokens)
        if (body.assignedUserId) {
          await assertAssignableHumanUser(auth.tenantId, body.assignedUserId)
        }
        assertValidIpAllowlist(body.ipAllowlist)
        await assertActivatableMcpServerNames(auth.tenantId, body.mcpServerNames)

        const createdBy = await resolveActorUserId(auth)
        if (!createdBy) {
          throw new ApiError(409, "your administrator account is not provisioned in this tenant")
        }

        const keyId = crypto.randomUUID()

        const plaintextToken = await generateIntegrationPlaintextToken()
        const tokenHash = await hashIntegrationToken(plaintextToken)
        const expiresAt = body.expiresInHours ? new Date(nowMs() + body.expiresInHours * 60 * 60 * 1000) : null

        const [row] = await withTenantDbTransaction(auth.tenantId, async (tx) => {
          const serviceAccount = body.serviceAccountId
            ? await findEnabledIntegrationServiceAccount(tx, auth.tenantId, body.serviceAccountId)
            : undefined
          if (body.serviceAccountId && !serviceAccount) {
            throw new ApiError(404, "enabled integration service account not found")
          }
          const actingUserId =
            serviceAccount?.actingUserId ??
            body.assignedUserId ??
            (await createSyntheticIntegrationUser(tx, {
              tenantId: auth.tenantId,
              keyId,
              label: body.label,
            }))

          const [agent] = await tx
            .insert(agentRegistrationTable)
            .values({
              tenantId: auth.tenantId,
              userId: actingUserId,
              hostname: body.label,
              agentVersion: "gateway",
              agentType: "integration",
              sessionCount: 0,
              uptimeSeconds: 0,
              lastHeartbeatAt: new Date(),
            })
            .returning({ id: agentRegistrationTable.id })

          const rows = await tx
            .insert(integrationAccessKeyTable)
            .values({
              id: keyId,
              tenantId: auth.tenantId,
              actingUserId,
              assignedUserId: body.assignedUserId,
              ...(body.serviceAccountId ? { serviceAccountId: body.serviceAccountId } : {}),
              agentRegistrationId: agent!.id,
              tokenHash,
              label: body.label,
              roleIds: body.roleIds,
              allowedModelIds: body.allowedModelIds,
              expiresAt,
              ipAllowlist: body.ipAllowlist,
              rateLimitRpm: body.rateLimitRpm,
              selfRotationEnabled: body.selfRotationEnabled,
              rotationIntervalHours: body.rotationIntervalHours,
              mcpServerNames: body.mcpServerNames,
              clientExecutionRules: body.clientExecutionRules,
              allowClientDeclaredTools: body.allowClientDeclaredTools,
              plantCanaryTokens: body.plantCanaryTokens ?? CANARY_PLANTING_DEFAULT,
              createdBy,
              createdByEmail: auth.email || null,
            })
            .returning()
          await recordCredentialChange(auth, request, 201, {
            resourceId: rows[0]!.id,
            before: null,
            after: rows[0]!,
            details: body.serviceAccountId ? { serviceAccountId: body.serviceAccountId } : {},
          })
          return rows
        })

        const assignedUsers = await loadAssignedUserSummaries(body.assignedUserId ? [body.assignedUserId] : [])
        return createdResponse(
          request,
          row!.id,
          {
            data: {
              ...enrichIntegrationKeyInfo(row!, assignedUsers),
              plaintextToken,
            },
          },
          { "Cache-Control": "no-store" },
        )
      },
      { secretFields: ["plaintextToken"] },
    )
  } catch (e) {
    return handleError(e)
  }
}
