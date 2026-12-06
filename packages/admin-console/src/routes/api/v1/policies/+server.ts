import { z } from "zod"
import { eq } from "drizzle-orm"
import { db } from "#db"
import { policyTable } from "#schema"
import { requireAuth, requireRole } from "#lib/server/auth.ts"
import { auditLog } from "#lib/server/audit.ts"
import { createdResponse, handleError, parseBody, parseInput } from "#lib/server/api-utils.ts"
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
import type { RequestHandler } from "./$types"
import { createdOnce } from "#lib/server/created-once.ts"

const createPolicySchema = z.strictObject({
  name: z.string().min(1).max(255),
  type: PolicyType,
  rules: z.array(PolicyRuleInput).default([]),
  roleIds: PolicyRoleTargets.default([]),
  userIds: PolicyUserTargets.default([]),
  priority: z.number().int().min(0).default(0),
  enabled: z.boolean().default(true),
})

const ListQuery = z.strictObject({ ...Page.queryShape({ defaultLimit: 200, maxLimit: 500 }) })

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireAuth(request)
    const query = parseInput(ListQuery, Object.fromEntries(url.searchParams))
    const policies = await db().select().from(policyTable).where(eq(policyTable.tenantId, auth.tenantId))
    return pageResponse(paginate(policies, query, { kind: "policies", key: (policy) => [policy.name, policy.id] }))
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
      const rules = savablePolicyRules(body.type, body.rules)
      assertAttachmentPolicyUntargeted(body.type, body.roleIds, body.userIds)
      await assertPolicyTargetsInTenant(auth.tenantId, body)

      const [policy] = await db()
        .insert(policyTable)
        .values({
          tenantId: auth.tenantId,
          name: body.name,
          type: body.type,
          rules,
          roleIds: body.roleIds,
          userIds: body.userIds,
          priority: body.priority,
          enabled: body.enabled,
        })
        .returning()

      await auditLog(auth, request, 201, { resourceId: policy?.id, details: policyTargetAuditDetails(body) })
      ConfigPublisher.publishConfigChanged(auth.tenantId, "policies")
      return createdResponse(request, policy.id, { data: policy })
    })
  } catch (e) {
    return handleError(e)
  }
}
