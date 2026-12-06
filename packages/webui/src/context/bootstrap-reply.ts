import { ManagedConfigV2 } from "@vindcom/platform-core/config/managed-config-v2"
import { requestDeviceBootstrap } from "@vindcom/platform-core/api/device-bootstrap"
import type { TokenSet } from "@/utils/oidc"
import { authDebug } from "@/utils/auth-debug"
import { setManagedClientLogLevel } from "@/utils/client-log"
import type { EnterpriseConfigState } from "@/context/enterprise-config"
import { BootstrapRefusal } from "@/context/bootstrap-failure"

export async function fetchBootstrap(adminConsoleUrl: string, token: string): Promise<ManagedConfigV2.BootstrapBody> {
  authDebug.info("callBootstrapApi: requesting bootstrap", { adminConsoleUrl })
  const outcome = await requestDeviceBootstrap({ adminConsoleUrl, token })
  if (outcome.kind === "refused") {
    authDebug.info("callBootstrapApi: refused", { status: outcome.status, code: outcome.code })
    throw new BootstrapRefusal(outcome.status, outcome.code)
  }
  authDebug.info("callBootstrapApi: response received", { status: outcome.response.status })

  const parsed = ManagedConfigV2.parseBootstrap(await outcome.response.json())
  if (!parsed.success)
    throw new Error("Bootstrap failed: the admin console reply did not match the device API contract")
  const logging = parsed.data.config.logging
  setManagedClientLogLevel(logging?.level, logging?.debugUntil)
  return parsed.data
}

export function enterpriseStateOf(
  adminConsoleUrl: string,
  tokens: TokenSet,
  data: ManagedConfigV2.BootstrapBody,
): EnterpriseConfigState {
  return {
    adminConsoleUrl,
    tokens,
    tenant: data.tenant,
    user: data.user,
    branding: {},
    configVersion: data.config.version,
    config: data.config,
  }
}
