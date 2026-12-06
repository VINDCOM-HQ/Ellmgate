import { z } from "zod"
import type {
  HiveMindAbacPolicyApi,
  HiveMindAbacPolicyChange,
  HiveMindHostOperator,
} from "@vindcom/platform-core/enterprise-contracts/hivemind-console"
import { requireAuth, type AuthContext } from "#lib/server/auth.ts"
import { parseBody } from "#lib/server/api-utils.ts"
import { loadHiveMindConsole, loadHiveMindConsoleServer } from "#lib/server/enterprise-loader.ts"

export const ABAC_POLICY_NO_STORE = { "Cache-Control": "no-store" } as const

const JsonObject = z.record(z.string(), z.unknown())

export type AbacPolicyCaller = {
  readonly auth: AuthContext
  readonly operator: HiveMindHostOperator
  readonly policies: HiveMindAbacPolicyApi
}

export async function abacPolicyCaller(request: Request): Promise<AbacPolicyCaller> {
  await requireAuth(request)
  const authority = await (await loadHiveMindConsoleServer()).requireOperator(request)
  const policies = (await loadHiveMindConsole()).api.abacPolicies
  return {
    auth: authority.auth,
    operator: {
      tenantId: authority.tenantId,
      actorId: authority.actorId,
      email: authority.email,
      auth: {
        tenantId: authority.auth.tenantId,
        userId: authority.auth.userId,
        email: authority.auth.email,
        sessionId: authority.auth.session?.id,
      },
    },
    policies,
  }
}

export async function abacPolicyBody(request: Request): Promise<Record<string, unknown>> {
  return parseBody(request, JsonObject)
}

export function abacPolicyQuery(url: URL): Record<string, string | string[]> {
  return Object.fromEntries(
    [...new Set(url.searchParams.keys())].map((key) => {
      const values = url.searchParams.getAll(key)
      return [key, values.length === 1 ? (values[0] ?? "") : values]
    }),
  )
}

export type AbacPolicyAuditAction = "create" | "update" | "suspend" | "revoke"

export function abacPolicyAudit(action: AbacPolicyAuditAction, policy: HiveMindAbacPolicyChange) {
  return {
    resource: "hivemind_abac_policy",
    resourceId: policy.id,
    action: `abac_policy.${action}`,
    details: {
      entityType: policy.entityType,
      policyStatus: policy.status,
      policyVersion: policy.policyVersion,
      auditEventId: policy.auditEventId,
      revisionId: policy.revisionId,
    },
  }
}
