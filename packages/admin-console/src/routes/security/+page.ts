import { loadSecurityView } from "#lib/enterprise-ui/loaders/security.ts"
import type { PageLoad } from "./$types"

export const load: PageLoad = async ({ data }) => ({ ...data, enterpriseView: await loadSecurityView("settings") })
