import type { EnterpriseOidcLoginContract } from "@vindcom/platform-core/enterprise-contracts/oidc-login"
import { EnterpriseEditionRequired } from "../errors.ts"

export async function loadEnterpriseOidcLogin(): Promise<EnterpriseOidcLoginContract> {
  try {
    const mod = await import("@vindcom/enterprise-core-ee/auth/oidc-login")
    return mod.EnterpriseOidcLogin
  } catch {
    throw new EnterpriseEditionRequired()
  }
}
