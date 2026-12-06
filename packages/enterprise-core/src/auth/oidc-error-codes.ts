export const OIDC_LOGIN_ERROR_NAME = "OidcLoginError"
export const OIDC_DISCOVERY_HTTP_ERROR_NAME = "OidcDiscoveryHttpError"
export const OIDC_DISCOVERY_REJECTED_ERROR_NAME = "OidcDiscoveryRejectedError"

export const OIDC_LOGIN_ERROR_CODES = {
  providerNotConfigured: "provider_not_configured",
} as const

export type OidcLoginErrorCode = (typeof OIDC_LOGIN_ERROR_CODES)[keyof typeof OIDC_LOGIN_ERROR_CODES]
