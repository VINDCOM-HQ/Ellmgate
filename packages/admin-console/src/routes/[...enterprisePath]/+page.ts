import { loadExtensionView } from "#lib/enterprise-ui/loaders/extension-views.ts"
import type { PageLoad } from "./$types"

export const load: PageLoad = async ({ data }) => ({
  ...data,
  enterpriseView: data.extensionView === null ? null : await loadExtensionView(data.extensionView),
})
