import type { SecurityViewPropsMap } from "@vindcom/platform-core/enterprise-contracts/security-views"
import { createEnterpriseViewLoader } from "#lib/enterprise-ui/view-loader.ts"

export const loadSecurityView = createEnterpriseViewLoader<SecurityViewPropsMap>(
  async () => (await import("@vindcom/admin-console-ui-enterprise/views/security")).securityViews,
)
