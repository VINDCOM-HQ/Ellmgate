import type { ConsoleViewPropsMap } from "@vindcom/platform-core/enterprise-contracts/console-views"
import { createEnterpriseViewLoader } from "#lib/enterprise-ui/view-loader.ts"

export const loadExtensionView = createEnterpriseViewLoader<ConsoleViewPropsMap>(
  async () => (await import("@vindcom/admin-console-ui-enterprise/views/extensions")).extensionViews,
)
