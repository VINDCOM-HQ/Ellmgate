import { guardPageLoad } from "#lib/server/page-auth.ts"
import { requireRole } from "#lib/server/auth.ts"
import { gatewayChatBaseUrl } from "#lib/server/gateway-chat-url.ts"
import { listActivatableMcpServerNames, listSelectableModels } from "#lib/server/integration-access-key.ts"
import { getEffectiveLicenseContext } from "#lib/server/license-features.ts"
import type { PageServerLoad } from "./$types"

export const load: PageServerLoad = async ({ request, url }) => {
  const auth = await guardPageLoad(url, () => requireRole(request, ["manage_ai", "view_configuration"]))
  return {
    gatewayBaseUrl: gatewayChatBaseUrl(),
    activatableMcpServers: await listActivatableMcpServerNames(auth.tenantId),
    selectableModels: await listSelectableModels(auth.tenantId),
    canaryTokensLicensed: (await getEffectiveLicenseContext(auth.tenantId)).features.basicSecretScanning === true,
  }
}
