import { gatewayDevicePolicy, type GatewayDevicePolicy } from "./gateway-device-policy"
import { loadUserKeyPolicy } from "./enrollment/user-key-policy"
import type { GatewayIdentityProvider } from "./identity-provider-types"

export async function readGatewayDevicePolicy(
  tenantId: string,
  identityProvider: GatewayIdentityProvider | null,
): Promise<GatewayDevicePolicy | null> {
  return gatewayDevicePolicy(await loadUserKeyPolicy(tenantId), identityProvider)
}
