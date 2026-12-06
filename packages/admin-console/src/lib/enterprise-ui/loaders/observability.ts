import type { ObservabilityViewPropsMap } from "@vindcom/platform-core/enterprise-contracts/observability-views"
import { createEnterpriseViewLoader } from "#lib/enterprise-ui/view-loader.ts"

export const loadObservabilityView = createEnterpriseViewLoader<ObservabilityViewPropsMap>(
  async () => (await import("@vindcom/admin-console-ui-enterprise/views/observability")).observabilityViews,
)
