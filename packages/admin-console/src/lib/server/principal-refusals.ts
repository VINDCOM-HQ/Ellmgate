import { ApiError } from "@vindcom/platform-core/http/api-error"

export const INTEGRATION_PRINCIPAL_MANAGED = "integration_principal_managed"
export const SELF_ACTION_REFUSED = "self_action_refused"

export function serviceCredentialRejected(): ApiError {
  return new ApiError(401, "The service credential is missing or not valid.", "unauthorized")
}

export function integrationPrincipalManaged(): ApiError {
  return new ApiError(
    403,
    "This integration principal is managed by its integration and cannot be changed here.",
    INTEGRATION_PRINCIPAL_MANAGED,
  )
}

export function selfActionRefused(message: string): ApiError {
  return new ApiError(422, message, SELF_ACTION_REFUSED)
}

export function usageRecordRefused(): ApiError {
  return new ApiError(403, "The gateway may not record usage for this principal.", "forbidden")
}
