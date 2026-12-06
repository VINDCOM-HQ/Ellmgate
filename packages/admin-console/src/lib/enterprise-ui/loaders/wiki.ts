import type { WikiViewPropsMap } from "@vindcom/platform-core/enterprise-contracts/hivemind-console"
import { createEnterpriseViewLoader } from "#lib/enterprise-ui/view-loader.ts"

export const loadWikiView = createEnterpriseViewLoader<WikiViewPropsMap>(
  async () => (await import("@vindcom/admin-console-ui-enterprise/views/wiki")).wikiViews,
)
