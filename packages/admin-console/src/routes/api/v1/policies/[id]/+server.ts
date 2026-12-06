import { z } from "zod"
import { eq, and } from "drizzle-orm"
import { db } from "#db"
import { policyTable } from "#schema"
import { requireAuth, requireRole } from "#lib/server/auth.ts"
import { auditLog } from "#lib/server/audit.ts"
import { parseBody, parseInput, handleError, apiErrorResponse } from "#lib/server/api-utils.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { assertSavableContentFilterPolicy } from "#lib/server/content-filter-rules.ts"
import { PolicyRuleInput, savablePolicyRules } from "#lib/server/policy-rule-validation.ts"
import { assertAttachmentPolicyUntargeted } from "#lib/server/attachment-policy-rules.ts"
import { isAttachmentType } from "#lib/attachment-policy.ts"
import {
  PolicyRoleTargets,
  PolicyUserTargets,
  assertPolicyTargetsInTenant,
  policyTargetAuditDetails,
} from "#lib/server/policy-targets.ts"
import { PolicyType } from "#lib/policy-type.ts"
import type { RequestHandler } from "./$types"
import { validationError } from "@vindcom/platform-core/http/api-error"

const updatePolicySchema = z
  .strictObject({
    name: z.string().min(1).max(255),
    type: PolicyType,
    rules: z.array(PolicyRuleInput),
    roleIds: PolicyRoleTargets,
    userIds: PolicyUserTargets,
    priority: z.number().int().min(0),
    enabled: z.boolean(),
  })
  .partial()

const PolicyId = z.string().uuid()

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAuth(request)
    const policyId = parseInput(PolicyId, params.id)
    const [policy] = await db()
      .select()
      .from(policyTable)
      .where(and(eq(policyTable.id, policyId), eq(policyTable.tenantId, auth.tenantId)))
      .limit(1)

    if (!policy) {
      return apiErrorResponse({ status: 404, message: "Policy not found" })
    }
    return Response.json({ data: policy })
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    const policyId = parseInput(PolicyId, params.id)
    const body = await parseBody(request, updatePolicySchema)
    if (Object.keys(body).length === 0) {
      throw validationError("", "No policy fields to update")
    }

    const checkedRules = await checkedRuleUpdate(auth.tenantId, policyId, body)
    if (checkedRules === null) {
      return apiErrorResponse({ status: 404, message: "Policy not found" })
    }
    await assertPolicyTargetsInTenant(auth.tenantId, body)

    const [updated] = await db()
      .update(policyTable)
      .set({ ...body, ...checkedRules })
      .where(and(eq(policyTable.id, policyId), eq(policyTable.tenantId, auth.tenantId)))
      .returning()

    if (!updated) {
      return apiErrorResponse({ status: 404, message: "Policy not found" })
    }

    await auditLog(auth, request, 200, { details: policyTargetAuditDetails(body) })
    ConfigPublisher.publishConfigChanged(auth.tenantId, "policies")
    return Response.json({ data: updated })
  } catch (e) {
    return handleError(e)
  }
}

async function checkedRuleUpdate(
  tenantId: string,
  policyId: string,
  body: z.infer<typeof updatePolicySchema>,
): Promise<{ rules?: Record<string, unknown>[] } | null> {
  if (body.type === undefined && body.rules === undefined && body.roleIds === undefined && body.userIds === undefined) {
    return {}
  }
  const [current] = await db()
    .select({
      type: policyTable.type,
      rules: policyTable.rules,
      roleIds: policyTable.roleIds,
      userIds: policyTable.userIds,
    })
    .from(policyTable)
    .where(and(eq(policyTable.id, policyId), eq(policyTable.tenantId, tenantId)))
    .limit(1)
  if (!current) return null
  const type = body.type ?? current.type
  assertSavableContentFilterPolicy(type, body.rules ?? current.rules)
  assertAttachmentPolicyUntargeted(type, body.roleIds ?? current.roleIds, body.userIds ?? current.userIds)
  if (body.rules !== undefined) return { rules: savablePolicyRules(type, body.rules) }
  const attachmentKindChanged = isAttachmentType(type) !== isAttachmentType(current.type)
  return attachmentKindChanged ? { rules: savablePolicyRules(type, current.rules) } : {}
}

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    const policyId = parseInput(PolicyId, params.id)

    const [deleted] = await db()
      .delete(policyTable)
      .where(and(eq(policyTable.id, policyId), eq(policyTable.tenantId, auth.tenantId)))
      .returning()

    if (!deleted) {
      return apiErrorResponse({ status: 404, message: "Policy not found" })
    }

    await auditLog(auth, request, 204)
    ConfigPublisher.publishConfigChanged(auth.tenantId, "policies")
    return new Response(null, { status: 204 })
  } catch (e) {
    return handleError(e)
  }
}
