import type { BotHostViewPropsMap } from "@vindcom/platform-core/enterprise-contracts/bot-host-views"
import { createEnterpriseViewLoader } from "#lib/enterprise-ui/view-loader.ts"

export const loadBotHostView = createEnterpriseViewLoader<BotHostViewPropsMap>(
  async () => (await import("@vindcom/admin-console-ui-enterprise/views/bot-hosts")).botHostViews,
)
