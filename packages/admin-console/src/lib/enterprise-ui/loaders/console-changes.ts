import type { ConsoleChangeViewPropsMap } from "@vindcom/platform-core/enterprise-contracts/console-change-views"
import { createEnterpriseViewLoader } from "#lib/enterprise-ui/view-loader.ts"

export const loadConsoleChangeView = createEnterpriseViewLoader<ConsoleChangeViewPropsMap>(
  async () => (await import("@vindcom/admin-console-ui-enterprise/views/console-changes")).consoleChangeViews,
)
