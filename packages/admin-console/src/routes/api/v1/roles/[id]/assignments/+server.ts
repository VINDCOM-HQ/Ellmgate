import { z } from "zod"
import { Page } from "@vindcom/platform-core/http/page"
import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { USER_DIRECTORY_PERMISSIONS } from "#lib/access-permissions.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { pageResponse, paginate } from "#lib/server/paginate.ts"
import { loadVisibleRoleAssignees } from "#lib/server/role-assignees-view.ts"
import type { RequestHandler } from "./$types"

const AssignmentsQuery = z.strictObject(Page.queryShape({ defaultLimit: 100, maxLimit: 500 }))

export const GET: RequestHandler = async ({ request, params, url }) => {
  try {
    const auth = await requireAnyPermission(request, USER_DIRECTORY_PERMISSIONS)
    const page = parseInput(AssignmentsQuery, Object.fromEntries(url.searchParams))
    const assignees = await loadVisibleRoleAssignees(auth, params.id)
    return pageResponse(
      paginate(assignees.users, page, {
        kind: `role-assignments:${assignees.roleId}`,
        key: (user) => [user.displayName, user.id],
      }),
    )
  } catch (e) {
    return handleError(e)
  }
}
