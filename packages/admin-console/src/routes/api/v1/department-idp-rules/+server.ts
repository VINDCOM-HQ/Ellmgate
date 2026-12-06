import { DepartmentIdpRules } from "#lib/department-idp-rules.ts"
import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { requireIdentityProviderLicence } from "#lib/server/identity-provider-licence.ts"
import { auditLog } from "#lib/server/audit.ts"
import { createdResponse, parseBody, handleError } from "#lib/server/api-utils.ts"
import { createIdpRule, listIdpRules } from "#lib/server/department-utils.ts"
import type { RequestHandler } from "./$types"
import { createdOnce } from "#lib/server/created-once.ts"

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireAnyPermission(request, ["manage_departments", "view_configuration"])
    const rules = await listIdpRules(auth.tenantId)
    return Response.json({ data: rules })
  } catch (e) {
    return handleError(e)
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireAnyPermission(request, ["manage_departments"])
    await requireIdentityProviderLicence()
    const body = await parseBody(request, DepartmentIdpRules.Create)
    return await createdOnce("department-idp-rules", request, auth, body, async () => {
      const rule = await createIdpRule(auth.tenantId, body)
      await auditLog(auth, request, 201, {
        forceLog: true,
        details: { resource: "department_idp_rule", action: "create", ruleId: rule.id },
      })
      return createdResponse(request, rule.id, { data: rule })
    })
  } catch (e) {
    return handleError(e)
  }
}
