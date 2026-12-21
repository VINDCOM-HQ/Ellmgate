import { z } from "zod"
import { eq, and } from "drizzle-orm"
import { db } from "#db"
import { userTable, roleTable } from "#schema"
import { requireRole } from "#lib/server/auth.ts"
import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { userPublicColumns } from "#lib/server/user-public-columns.ts"
import { loadMatchedRoleIdsForUser } from "#lib/server/user-role-matches.ts"
import { USER_DIRECTORY_PERMISSIONS } from "#lib/access-permissions.ts"
import { isVisibleInDirectory, resolveUserDirectoryUserIds } from "#lib/server/user-directory-scope.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { parseBody, parseInput, handleError, ApiError, apiErrorResponse } from "#lib/server/api-utils.ts"
import { isIntegrationServiceUser } from "#lib/server/integration-service-user.ts"
import { isHiddenServiceAccount } from "#lib/server/service-principal.ts"
import { resolveAdminActor } from "#lib/server/enrollment/admin-actor.ts"
import { trustedClientAddress } from "#lib/server/enrollment/rate-limits.ts"
import { deleteUserRevokingKeys } from "#lib/server/enrollment/user-key-revocation.ts"
import { postgresCode } from "#lib/server/enrollment/pg-errors.ts"
import { recordBotRevocation } from "#lib/server/enrollment/revocation-events.ts"
import { revokeUserCredentials } from "#lib/server/user-credential-revocation.ts"
import { CredentialEpoch } from "#lib/server/credential-epoch.ts"
import { CredentialStateStore } from "#lib/server/credential-state-store.ts"
import { ConsoleAccessHolders } from "#lib/server/console-access-holders.ts"
import { AdminTargetAuthority } from "#lib/server/admin-target-authority.ts"
import type { RequestHandler } from "./$types"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { integrationPrincipalManaged, selfActionRefused } from "#lib/server/principal-refusals.ts"

const updateUserSchema = z
  .object({
    enabled: z.boolean(),
  })
  .partial()

const userIdSchema = z.string().uuid()

const USER_STATE_KEYS = ["enabled", "credentialVersion", "tokensValidAfter"]

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAnyPermission(request, USER_DIRECTORY_PERMISSIONS)
    const userId = parseInput(userIdSchema, params.id)
    const [user] = await db()
      .select(userPublicColumns)
      .from(userTable)
      .where(and(eq(userTable.id, userId), eq(userTable.tenantId, auth.tenantId)))
      .limit(1)

    if (
      !user ||
      isHiddenServiceAccount(user) ||
      !isVisibleInDirectory(await resolveUserDirectoryUserIds(auth), user.id)
    ) {
      return apiErrorResponse({ status: 404, message: "User not found" })
    }

    const [roles, matchedRoleIds] = await Promise.all([
      db().select().from(roleTable).where(eq(roleTable.tenantId, auth.tenantId)),
      loadMatchedRoleIdsForUser(auth.tenantId, user.id),
    ])
    const matched = new Set(matchedRoleIds)
    const matchedRoles = roles.filter((role) => matched.has(role.id))

    return Response.json({ data: { ...user, matchedRoles } }, { headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_users")
    const userId = parseInput(userIdSchema, params.id)
    const body = await parseBody(request, updateUserSchema)

    const [existing] = await db()
      .select()
      .from(userTable)
      .where(and(eq(userTable.id, userId), eq(userTable.tenantId, auth.tenantId)))
      .limit(1)

    if (!existing || isHiddenServiceAccount(existing)) {
      return apiErrorResponse({ status: 404, message: "User not found" })
    }

    if (isIntegrationServiceUser(existing)) {
      throw integrationPrincipalManaged()
    }

    const disabling = body.enabled === false && existing.enabled
    const enabling = body.enabled === true && !existing.enabled
    const [row] = await ConsoleAccessHolders.serialise(auth.tenantId, async (tx) => {
      if (disabling || enabling) {
        await AdminTargetAuthority.enforce(auth, request, existing.id, disabling ? "disable" : "enable")
      }
      if (disabling) await ConsoleAccessHolders.guard(auth.tenantId, ConsoleAccessHolders.withoutUser(existing.id))
      const rows = await tx
        .update(userTable)
        .set(disabling ? { ...body, ...CredentialStateStore.bump() } : body)
        .where(and(eq(userTable.id, userId), eq(userTable.tenantId, auth.tenantId)))
        .returning({ ...userPublicColumns, ...CredentialStateStore.bumped })
      if (rows.length > 0 && disabling) {
        await recordBotRevocation(auth.tenantId, { kind: "user_offboarded", userId }, tx)
      }
      return rows
    })

    if (!row) {
      return apiErrorResponse({ status: 404, message: "User not found" })
    }
    const { credentialVersion, tokensValidAfter, ...updated } = row

    if (enabling) {
      await recordConsoleChange(auth, request, 200, {
        action: "user.enable",
        resource: "user",
        resourceId: existing.id,
        before: existing,
        after: row,
        keys: USER_STATE_KEYS,
      })
      return Response.json({ data: updated })
    }

    if (!disabling) {
      await recordConsoleChange(auth, request, 200, {
        resourceId: existing.id,
        before: existing,
        after: row,
        keys: USER_STATE_KEYS,
      })
      return Response.json({ data: updated })
    }

    const revoked = await revokeUserCredentials({
      tenantId: auth.tenantId,
      userUuid: existing.id,
      subjects: [existing.id, existing.idpUserId, existing.entraObjectId].filter(
        (subject): subject is string => typeof subject === "string",
      ),
    })
    await recordConsoleChange(auth, request, 200, {
      resource: "user",
      resourceId: existing.id,
      action: "user.disable",
      before: existing,
      after: row,
      keys: USER_STATE_KEYS,
      details: CredentialEpoch.revocationAuditDetails(revoked, { credentialVersion, tokensValidAfter }),
    })
    return Response.json({ data: updated })
  } catch (e) {
    return handleError(e)
  }
}

function isOwnAccount(
  subject: string,
  target: { readonly id: string; readonly idpUserId: string | null; readonly entraObjectId: string | null },
): boolean {
  return target.id === subject || target.idpUserId === subject || target.entraObjectId === subject
}

const FOREIGN_KEY_VIOLATION = "23503"

function deleteRefusal(error: unknown): unknown {
  if (postgresCode(error) !== FOREIGN_KEY_VIOLATION) return error
  return new ApiError(
    409,
    "This user still owns integration access keys. Reassign or delete those keys, then try again.",
  )
}

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_users")
    const userId = parseInput(userIdSchema, params.id)

    const [existing] = await db()
      .select()
      .from(userTable)
      .where(and(eq(userTable.id, userId), eq(userTable.tenantId, auth.tenantId)))
      .limit(1)

    if (!existing || isHiddenServiceAccount(existing)) {
      return apiErrorResponse({ status: 404, message: "User not found" })
    }

    if (isIntegrationServiceUser(existing)) {
      throw integrationPrincipalManaged()
    }

    if (isOwnAccount(auth.userId, existing)) {
      throw selfActionRefused("You cannot delete your own account.")
    }

    if (existing.isOwner) {
      throw new ApiError(403, "The owner account cannot be deleted.")
    }

    if (existing.authSource !== "local" && existing.lastLoginAt !== null) {
      throw validationError(
        "",
        "IdP-managed users are re-created on their next sign-in. Disable the user here and remove them in your identity provider instead.",
      )
    }

    const actor = await resolveAdminActor(auth)
    await ConsoleAccessHolders.serialise(auth.tenantId, async () => {
      await AdminTargetAuthority.enforce(auth, request, existing.id, "delete")
      await ConsoleAccessHolders.guard(auth.tenantId, ConsoleAccessHolders.withoutUser(existing.id))
      await deleteUserRevokingKeys({
        tenantId: auth.tenantId,
        userId,
        actor: { ...actor, clientAddress: trustedClientAddress(request) },
      }).catch((error: unknown) => {
        throw deleteRefusal(error)
      })
    })

    await recordConsoleChange(auth, request, 204, { resourceId: existing.id, before: existing, after: null })
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}
