export const SERVICE_AUTH_SOURCE = "service"
export const SERVICE_IDP_PREFIX = "service:"
export const INTEGRATION_IDP_PREFIX = "integration:"
export const INTEGRATION_SERVICE_AUTH_SOURCE = "integration_service"
export const EVALUATION_SERVICE_IDP_USER_ID = "service:evaluations"

type ServiceAccountFields = { idpUserId?: string | null; authSource?: string | null }

export function isServiceIdentity(identity: string | null | undefined): boolean {
  return typeof identity === "string" && identity.startsWith(SERVICE_IDP_PREFIX)
}

export function isReservedHumanIdentity(identity: string | null | undefined): boolean {
  return isServiceIdentity(identity) || Boolean(identity?.startsWith(INTEGRATION_IDP_PREFIX))
}

export function isEvaluationServicePrincipal(user: ServiceAccountFields): boolean {
  return user.idpUserId === EVALUATION_SERVICE_IDP_USER_ID
}

export function isHiddenServiceAccount(user: ServiceAccountFields): boolean {
  return (
    user.authSource === SERVICE_AUTH_SOURCE ||
    user.authSource === INTEGRATION_SERVICE_AUTH_SOURCE ||
    isServiceIdentity(user.idpUserId)
  )
}
