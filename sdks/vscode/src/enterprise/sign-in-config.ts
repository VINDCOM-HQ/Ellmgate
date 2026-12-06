import { SignInSettings } from "@vindcom/platform-core/auth/sign-in-settings"
import { UrlValidation } from "@vindcom/platform-core/security/url-validation"
import { ReleasePolicy } from "./release-policy"
import type { EnterpriseAuthConfig } from "./types"

export namespace SignInConfig {
  export function fromSettings(
    settings: SignInSettings.Document,
    build: ReleasePolicy.Build,
  ): EnterpriseAuthConfig | null {
    const allowLoopbackHttp = ReleasePolicy.allowsLoopbackHttp(build)
    if (!SignInSettings.parse(settings, { allowLoopbackHttp })) return null
    if (!ReleasePolicy.acceptsConsoleUrl(build, settings.consoleUrl)) return null
    if (!UrlValidation.validateAdminConsoleUrl(settings.consoleUrl).valid) return null
    const exchange = settings.tokenExchange?.tokenEndpoint
    return {
      tenantId: "",
      clientId: settings.clientIds.vscode,
      adminConsoleUrl: settings.consoleUrl.replace(/\/+$/, ""),
      scopes: [...settings.scopes],
      discoveryUrl: SignInSettings.discoveryUrl(settings),
      issuer: settings.issuer.replace(/\/+$/, ""),
      idpType: settings.provider,
      ...(exchange ? { tokenExchangeEndpoint: exchange } : {}),
    }
  }
}
