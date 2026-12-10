import { z } from "zod"
import { eq, and } from "drizzle-orm"
import { db, withTenantDbTransaction } from "#db"
import { policyTable } from "#schema"
import { requireRole } from "#lib/server/auth.ts"
import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { POLICY_VIEW_PERMISSIONS } from "#lib/access-permissions.ts"
import { recordConsoleChangeAtomically } from "#lib/server/console-change.ts"
import { NO_STORE_HEADERS, parseBody, parseInput, handleError, apiErrorResponse } from "#lib/server/api-utils.ts"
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
import {
  PolicyControlsInput,
  PolicyOnBlockInput,
  assertControlsAllowed,
} from "#lib/server/policy-controls-validation.ts"
import type { RequestHandler } from "./$types"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { assertPriorityFree, withPriorityConflict } from "#lib/server/policy-priority.ts"
import { ruleIdAuditDetails, rulesWithIds } from "#lib/server/policy-rule-id-store.ts"

const updatePolicySchema = z
  .strictObject({
    name: z.string().min(1).max(255),
    type: PolicyType,
    rules: z.array(PolicyRuleInput),
    controls: PolicyControlsInput,
    onBlock: PolicyOnBlockInput,
    roleIds: PolicyRoleTargets,
    userIds: PolicyUserTargets,
    priority: z.number().int().min(0),
    enabled: z.boolean(),
  })
  .partial()

const PolicyId = z.string().uuid()

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAnyPermission(request, POLICY_VIEW_PERMISSIONS)
    const policyId = parseInput(PolicyId, params.id)
    const [policy] = await db()
      .select()
      .from(policyTable)
      .where(and(eq(policyTable.id, policyId), eq(policyTable.tenantId, auth.tenantId)))
      .limit(1)

    if (!policy) {
      return apiErrorResponse({ status: 404, message: "Policy not found" })
    }
    return Response.json({ data: policy }, { headers: NO_STORE_HEADERS })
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

    const current = await currentPolicy(auth.tenantId, policyId)
    if (!current) {
      return apiErrorResponse({ status: 404, message: "Policy not found" })
    }
    const checkedRules = await identifiedRules(auth.tenantId, policyId, current, checkedRuleUpdate(current, body), body)
    await assertPolicyTargetsInTenant(auth.tenantId, body)
    const priority = body.priority ?? current.priority
    if (body.priority !== undefined || body.type !== undefined) {
      await assertPriorityFree(auth.tenantId, body.type ?? current.type, priority, policyId)
    }

    const updated = await withTenantDbTransaction(auth.tenantId, async (tx) => {
      const [changed] = await withPriorityConflict(priority, () =>
        tx
          .update(policyTable)
          .set({ ...body, ...checkedRules })
          .where(and(eq(policyTable.id, policyId), eq(policyTable.tenantId, auth.tenantId)))
          .returning(),
      )
      if (!changed) return null
      await recordConsoleChangeAtomically(auth, request, 200, {
        resourceId: policyId,
        before: current,
        after: changed,
        details: { ...policyTargetAuditDetails(body), ...ruleIdAuditDetails(current.rules, changed.rules) },
      })
      return changed
    })

    if (!updated) {
      return apiErrorResponse({ status: 404, message: "Policy not found" })
    }

    ConfigPublisher.publishConfigChanged(auth.tenantId, "policies")
    return Response.json({ data: updated }, { headers: NO_STORE_HEADERS })
  } catch (e) {
    return handleError(e)
  }
}

type CurrentPolicy = Pick<
  typeof policyTable.$inferSelect,
  "name" | "type" | "rules" | "controls" | "onBlock" | "roleIds" | "userIds" | "priority" | "enabled"
>

async function currentPolicy(tenantId: string, policyId: string): Promise<CurrentPolicy | undefined> {
  const [current] = await db()
    .select({
      name: policyTable.name,
      type: policyTable.type,
      rules: policyTable.rules,
      controls: policyTable.controls,
      onBlock: policyTable.onBlock,
      roleIds: policyTable.roleIds,
      userIds: policyTable.userIds,
      priority: policyTable.priority,
      enabled: policyTable.enabled,
    })
    .from(policyTable)
    .where(and(eq(policyTable.id, policyId), eq(policyTable.tenantId, tenantId)))
    .limit(1)
  return current
}

function checkedRuleUpdate(
  current: CurrentPolicy,
  body: z.infer<typeof updatePolicySchema>,
): { rules?: Record<string, unknown>[] } {
  const touched = [body.type, body.rules, body.roleIds, body.userIds, body.controls].some((field) => field !== undefined)
  if (!touched) return {}
  const type = body.type ?? current.type
  assertSavableContentFilterPolicy(type, body.rules ?? current.rules)
  assertAttachmentPolicyUntargeted(type, body.roleIds ?? current.roleIds, body.userIds ?? current.userIds)
  assertControlsAllowed(type, body.controls ?? current.controls ?? [])
  if (body.rules !== undefined) return { rules: savablePolicyRules(type, body.rules) }
  const attachmentKindChanged = isAttachmentType(type) !== isAttachmentType(current.type)
  return attachmentKindChanged ? { rules: savablePolicyRules(type, current.rules) } : {}
}

async function identifiedRules(
  tenantId: string,
  policyId: string,
  current: CurrentPolicy,
  checked: { rules?: Record<string, unknown>[] },
  body: z.infer<typeof updatePolicySchema>,
): Promise<{ rules?: Record<string, unknown>[] }> {
  if (checked.rules === undefined || body.rules === undefined) return checked
  return { rules: await rulesWithIds(tenantId, policyId, body.type ?? current.type, checked.rules, current.rules) }
}

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    const policyId = parseInput(PolicyId, params.id)

    const deleted = await withTenantDbTransaction(auth.tenantId, async (tx) => {
      const [removed] = await tx
        .delete(policyTable)
        .where(and(eq(policyTable.id, policyId), eq(policyTable.tenantId, auth.tenantId)))
        .returning()
      if (!removed) return null
      await recordConsoleChangeAtomically(auth, request, 204, {
        resourceId: policyId,
        before: removed,
        after: null,
        details: ruleIdAuditDetails(removed.rules, []),
      })
      return removed
    })

    if (!deleted) {
      return apiErrorResponse({ status: 404, message: "Policy not found" })
    }

    ConfigPublisher.publishConfigChanged(auth.tenantId, "policies")
    return new Response(null, { status: 204, headers: NO_STORE_HEADERS })
  } catch (e) {
    return handleError(e)
  }
}
