import { z } from "zod"
import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { requireIdentityProviderLicence } from "#lib/server/identity-provider-licence.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { ApiError, NO_STORE_HEADERS, handleError, parseBody, parseInput } from "#lib/server/api-utils.ts"
import { deleteIdpRule, getIdpRule, updateIdpRule } from "#lib/server/department-utils.ts"
import { DepartmentIdpRules } from "#lib/department-idp-rules.ts"
import type { RequestHandler } from "./$types"

const ItemParams = z.strictObject({ id: z.uuid() })

function ruleNotFound(): ApiError {
  return new ApiError(404, "Department IdP rule not found", "not_found")
}

async function existingRule(tenantId: string, params: unknown) {
  const { id } = parseInput(ItemParams, params)
  const rule = await getIdpRule(tenantId, id)
  if (!rule) throw ruleNotFound()
  return rule
}

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAnyPermission(request, ["manage_departments", "view_configuration"])
    await requireIdentityProviderLicence()
    const rule = await existingRule(auth.tenantId, params)
    return Response.json({ data: rule }, { headers: NO_STORE_HEADERS })
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAnyPermission(request, ["manage_departments"])
    await requireIdentityProviderLicence()
    const rule = await existingRule(auth.tenantId, params)
    const change = await parseBody(request, DepartmentIdpRules.Update)
    const updated = await updateIdpRule(auth.tenantId, rule.id, change)
    if (!updated) throw ruleNotFound()
    await recordConsoleChange(auth, request, 200, {
      resourceId: rule.id,
      before: rule,
      after: updated,
      details: { resource: "department_idp_rule", action: "update", ruleId: rule.id },
    })
    return Response.json({ data: updated }, { headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAnyPermission(request, ["manage_departments"])
    await requireIdentityProviderLicence()
    const rule = await existingRule(auth.tenantId, params)
    const deleted = await deleteIdpRule(auth.tenantId, rule.id)
    if (!deleted) throw ruleNotFound()
    await recordConsoleChange(auth, request, 204, {
      resourceId: rule.id,
      before: deleted,
      after: null,
      details: { resource: "department_idp_rule", action: "delete", ruleId: rule.id, idpGroupId: rule.idpGroupId },
    })
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}
