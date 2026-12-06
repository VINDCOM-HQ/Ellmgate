import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { USER_DIRECTORY_PERMISSIONS } from "#lib/access-permissions.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { loadVisibleRoleAssignees } from "#lib/server/role-assignees-view.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAnyPermission(request, USER_DIRECTORY_PERMISSIONS)
    const assignees = await loadVisibleRoleAssignees(auth, params.id)
    return Response.json(
      {
        data: {
          visibleUserCount: assignees.users.length,
          hiddenUserCount: assignees.hiddenUserCount,
          unmatchedSubjectCount: assignees.unmatchedSubjectCount,
        },
      },
      { headers: { "Cache-Control": "no-store" } },
    )
  } catch (e) {
    return handleError(e)
  }
}
