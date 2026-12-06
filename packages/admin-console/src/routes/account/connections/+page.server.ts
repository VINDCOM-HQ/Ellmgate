import { requireEnterpriseUserPage } from "#lib/enterprise-ui/user-page.server.ts"
import type { PageServerLoad } from "./$types"

export const load: PageServerLoad = (event) => requireEnterpriseUserPage(event, "botHosts", "Connected accounts")
