import { eq } from "drizzle-orm"
import { z } from "zod"
import { db, withTenantDbTransaction } from "#db"
import { userTable, integrationAccessKeyTable } from "#schema"
import { requireRole } from "#lib/server/auth.ts"
import { getMergedPermissionFlags, requireAnyPermission } from "#lib/server/department-auth.ts"
import { userPublicColumns } from "#lib/server/user-public-columns.ts"
import { isVisibleInDirectory, resolveUserDirectoryUserIds } from "#lib/server/user-directory-scope.ts"
import { ROLE_DIRECTORY_PERMISSIONS, USER_DIRECTORY_PERMISSIONS, holdsAny } from "#lib/access-permissions.ts"
import { handleError, parseBody, parseInput, ApiError, createdResponse } from "#lib/server/api-utils.ts"
import { createdOnce } from "#lib/server/created-once.ts"
import { pageResponse, paginate } from "#lib/server/paginate.ts"
import { Page } from "@vindcom/platform-core/http/page"
import { listCurrentPrimaryDepartmentsForTenant } from "#lib/server/department-utils.ts"
import { loadMatchedRoleIdsByUser } from "#lib/server/user-role-matches.ts"
import { isIntegrationServiceUser } from "#lib/server/integration-service-user.ts"
import { isHiddenServiceAccount } from "#lib/server/service-principal.ts"
import { LocalAdmin } from "#lib/server/local-admin.ts"
import { LocalAuth } from "#lib/server/local-auth.ts"
import { resolveAuthMode } from "#lib/server/auth-mode.ts"
import type { RequestHandler } from "./$types"
import { recordConsoleChange } from "#lib/server/console-change.ts"

const ListQuery = z.strictObject({
  includeServiceAccounts: z.enum(["true", "false"]).optional(),
  ...Page.queryShape({ defaultLimit: 200, maxLimit: 500 }),
})

const createUserSchema = z.strictObject({
  email: z.string().trim().min(3).max(320),
  password: LocalAuth.newPasswordSchema,
})

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireAnyPermission(request, USER_DIRECTORY_PERMISSIONS)
    const query = parseInput(ListQuery, Object.fromEntries(url.searchParams))
    const includeServiceAccounts = query.includeServiceAccounts === "true"
    const directoryScope = await resolveUserDirectoryUserIds(auth)
    const showsRoles = holdsAny(await getMergedPermissionFlags(auth), ROLE_DIRECTORY_PERMISSIONS)

    const [users, primaryDepartments, matchedRoleIds, integrationKeys] = await Promise.all([
      db().select(userPublicColumns).from(userTable).where(eq(userTable.tenantId, auth.tenantId)),
      listCurrentPrimaryDepartmentsForTenant(auth.tenantId),
      showsRoles ? loadMatchedRoleIdsByUser(auth.tenantId) : Promise.resolve(null),
      withTenantDbTransaction(auth.tenantId, (tx) =>
        tx
          .select({
            id: integrationAccessKeyTable.id,
            actingUserId: integrationAccessKeyTable.actingUserId,
            assignedUserId: integrationAccessKeyTable.assignedUserId,
            label: integrationAccessKeyTable.label,
            roleIds: integrationAccessKeyTable.roleIds,
            revoked: integrationAccessKeyTable.revoked,
          })
          .from(integrationAccessKeyTable)
          .where(eq(integrationAccessKeyTable.tenantId, auth.tenantId)),
      ),
    ])

    const departmentByUserId = new Map(primaryDepartments.map((row) => [row.userId, row]))
    const integrationKeysByUserId = new Map<
      string,
      Array<{ id: string; label: string; roleIds: string[]; revoked: boolean }>
    >()
    for (const row of integrationKeys) {
      const ownerId = row.assignedUserId ?? row.actingUserId
      const summary = {
        id: row.id,
        label: row.label,
        roleIds: row.roleIds,
        revoked: row.revoked,
      }
      const existing = integrationKeysByUserId.get(ownerId) ?? []
      integrationKeysByUserId.set(ownerId, [...existing, summary])
    }

    const scopedUsers = users.filter(
      (user) => !isHiddenServiceAccount(user) && isVisibleInDirectory(directoryScope, user.id),
    )
    const visibleUsers = includeServiceAccounts
      ? scopedUsers
      : scopedUsers.filter((user) => !isIntegrationServiceUser(user))

    const page = paginate(visibleUsers, query, {
      kind: includeServiceAccounts ? "users:all" : "users:human",
      key: (user) => [user.email.toLowerCase(), user.id],
    })
    return pageResponse({
      nextCursor: page.nextCursor,
      data: page.data.map((user) => {
        const primary = departmentByUserId.get(user.id)
        const assignedKeys = integrationKeysByUserId.get(user.id) ?? []
        const accountKind = isIntegrationServiceUser(user) ? "integration" : "human"
        return {
          ...user,
          accountKind,
          ...(matchedRoleIds ? { matchedRoleIds: matchedRoleIds.get(user.id) ?? [] } : {}),
          integrationKeys: assignedKeys,
          integrationKey: assignedKeys[0] ?? null,
          primaryDepartment: primary
            ? {
                id: primary.departmentId,
                name: primary.departmentName,
                code: primary.departmentCode,
              }
            : null,
        }
      }),
    })
  } catch (e) {
    return handleError(e)
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_users")

    if (resolveAuthMode() !== "local") {
      throw new ApiError(403, "Local member accounts are turned off", "local_accounts_disabled")
    }

    const body = await parseBody(request, createUserSchema)
    return await createdOnce("users", request, auth, body, async () => {
      const identity = await LocalAdmin.createUser({
        email: body.email,
        password: body.password,
        tenantId: auth.tenantId,
      })

      await recordConsoleChange(auth, request, 201, {
        action: "create",
        resource: "user",
        resourceId: identity.userUuid,
        before: null,
        after: { email: identity.email },
        fields: ["password"],
      })

      return createdResponse(
        request,
        identity.userUuid,
        { data: { id: identity.userUuid, email: identity.email } },
        { "Cache-Control": "no-store" },
      )
    })
  } catch (e) {
    return handleError(e)
  }
}
