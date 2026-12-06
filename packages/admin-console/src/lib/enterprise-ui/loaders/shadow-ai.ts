import type { ShadowAiViewPropsMap } from "@vindcom/platform-core/enterprise-contracts/shadow-ai-views"
import { createEnterpriseViewLoader } from "#lib/enterprise-ui/view-loader.ts"

export const loadShadowAiView = createEnterpriseViewLoader<ShadowAiViewPropsMap>(
  async () => (await import("@vindcom/admin-console-ui-enterprise/views/shadow-ai")).shadowAiViews,
)
