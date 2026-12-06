import type { EvaluationsViewPropsMap } from "@vindcom/platform-core/enterprise-contracts/evaluations-views"
import { createEnterpriseViewLoader } from "#lib/enterprise-ui/view-loader.ts"

export const loadEvaluationsView = createEnterpriseViewLoader<EvaluationsViewPropsMap>(
  async () => (await import("@vindcom/admin-console-ui-enterprise/views/evaluations")).evaluationsViews,
)
