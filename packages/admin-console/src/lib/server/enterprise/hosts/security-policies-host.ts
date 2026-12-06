import type { SecurityPoliciesConsoleHost } from "@vindcom/platform-core/enterprise-contracts/security-policies"
import { isTableMissing } from "#lib/server/api-utils.ts"
import { auditDiff } from "#lib/server/audit-details.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { getEffectiveLicenseContext } from "#lib/server/license-features.ts"

export function createSecurityPoliciesHost(): SecurityPoliciesConsoleHost {
  return {
    licenceFor: async (tenantId) => {
      const { features } = await getEffectiveLicenseContext(tenantId)
      return { features }
    },
    isTableMissing,
    publishSecurityChanged: (tenantId) => {
      void ConfigPublisher.publishConfigChanged(tenantId, "security")
    },
    auditDiff: (before, after, keys) => auditDiff(before, after, keys),
  }
}
