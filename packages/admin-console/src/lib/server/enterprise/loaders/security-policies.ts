import { isEnterpriseModuleAbsent } from "@ellmgate-ai/util/enterprise-module-absence"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import type { SecurityPoliciesConsoleModule } from "@vindcom/platform-core/enterprise-contracts/security-policies"
import { isEnterpriseEditionRequired } from "../errors.ts"
import { createCachedEnterpriseLoader } from "./cached-loader.ts"

export const SECURITY_POLICIES_SPECIFIER = "@vindcom/admin-console-enterprise/security-policies"
export const SECURITY_POLICIES_UNAVAILABLE_MESSAGE = "Security policies are temporarily unavailable."

const securityPoliciesLoader = createCachedEnterpriseLoader<SecurityPoliciesConsoleModule>(
  "security-policies",
  async () => {
    const mod = await import("@vindcom/admin-console-enterprise/security-policies")
    return mod.securityPoliciesConsole
  },
)

export async function loadSecurityPolicies(): Promise<SecurityPoliciesConsoleModule> {
  return securityPoliciesLoader.load()
}

function moduleAbsent(error: unknown): boolean {
  if (!isEnterpriseEditionRequired(error)) return false
  return error.cause === undefined || isEnterpriseModuleAbsent(error.cause, SECURITY_POLICIES_SPECIFIER)
}

export function optionalSecurityPolicies(
  load: () => Promise<SecurityPoliciesConsoleModule>,
): () => Promise<SecurityPoliciesConsoleModule | null> {
  return async () => {
    try {
      return await load()
    } catch (error) {
      if (moduleAbsent(error)) return null
      throw new ApiError(503, SECURITY_POLICIES_UNAVAILABLE_MESSAGE, undefined, { cause: error })
    }
  }
}

export const loadOptionalSecurityPolicies = optionalSecurityPolicies(loadSecurityPolicies)
