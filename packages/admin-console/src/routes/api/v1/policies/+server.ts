import { z } from "zod"
import { eq } from "drizzle-orm"
import { db, withTenantDbTransaction } from "#db"
import { policyTable } from "#schema"
import { requireRole } from "#lib/server/auth.ts"
import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { POLICY_VIEW_PERMISSIONS } from "#lib/access-permissions.ts"
import { recordConsoleChangeAtomically } from "#lib/server/console-change.ts"
import { NO_STORE_HEADERS, createdResponse, handleError, parseBody, parseInput } from "#lib/server/api-utils.ts"
import { pageResponse, paginate } from "#lib/server/paginate.ts"
import { Page } from "@vindcom/platform-core/http/page"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { assertSavableContentFilterPolicy } from "#lib/server/content-filter-rules.ts"
import { PolicyRuleInput, savablePolicyRules } from "#lib/server/policy-rule-validation.ts"
import { assertAttachmentPolicyUntargeted } from "#lib/server/attachment-policy-rules.ts"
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
import { createdOnce } from "#lib/server/created-once.ts"
import { EditionLimitGuard } from "#lib/server/edition-limit-guard.ts"
import { priorityForCreate, withPriorityConflict } from "#lib/server/policy-priority.ts"
import { ruleIdAuditDetails, rulesWithIds } from "#lib/server/policy-rule-id-store.ts"

const createPolicySchema = z.strictObject({
  name: z.string().min(1).max(255),
  type: PolicyType,
  rules: z.array(PolicyRuleInput).default([]),
  controls: PolicyControlsInput.default([]),
  onBlock: PolicyOnBlockInput.default("inherit"),
  roleIds: PolicyRoleTargets.default([]),
  userIds: PolicyUserTargets.default([]),
  priority: z.number().int().min(0).optional(),
  enabled: z.boolean().default(true),
})

const ListQuery = z.strictObject({ ...Page.queryShape({ defaultLimit: 200, maxLimit: 500 }) })

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireAnyPermission(request, POLICY_VIEW_PERMISSIONS)
    const query = parseInput(ListQuery, Object.fromEntries(url.searchParams))
    const policies = await db().select().from(policyTable).where(eq(policyTable.tenantId, auth.tenantId))
    return pageResponse(
      paginate(policies, query, { kind: "policies", key: (policy) => [policy.name, policy.id] }),
      NO_STORE_HEADERS,
    )
  } catch (e) {
    return handleError(e)
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    const body = await parseBody(request, createPolicySchema)
    return await createdOnce("policies", request, auth, body, async () => {
      assertSavableContentFilterPolicy(body.type, body.rules)
      const rules = await rulesWithIds(auth.tenantId, null, body.type, savablePolicyRules(body.type, body.rules), [])
      assertAttachmentPolicyUntargeted(body.type, body.roleIds, body.userIds)
      assertControlsAllowed(body.type, body.controls)
      await assertPolicyTargetsInTenant(auth.tenantId, body)
      const priority = await priorityForCreate(auth.tenantId, body.type, body.priority)

      const policy = await withTenantDbTransaction(auth.tenantId, async (tx) => {
        await EditionLimitGuard.assertCanAdd(tx, auth.tenantId, "policies", [body.name])
        const [inserted] = await withPriorityConflict(priority, () =>
          tx
            .insert(policyTable)
            .values({
              tenantId: auth.tenantId,
              name: body.name,
              type: body.type,
              rules,
              controls: body.controls,
              onBlock: body.onBlock,
              roleIds: body.roleIds,
              userIds: body.userIds,
              priority,
              enabled: body.enabled,
            })
            .returning(),
        )
        await recordConsoleChangeAtomically(auth, request, 201, {
          resourceId: inserted?.id,
          before: null,
          after: inserted,
          details: { ...policyTargetAuditDetails(body), ...ruleIdAuditDetails([], inserted?.rules) },
        })
        return inserted
      })
      ConfigPublisher.publishConfigChanged(auth.tenantId, "policies")
      return createdResponse(request, policy.id, { data: policy }, NO_STORE_HEADERS)
    })
  } catch (e) {
    return handleError(e)
  }
}
