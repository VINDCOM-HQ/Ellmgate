import { ApiError, validationError } from "@vindcom/platform-core/http/api-error"

const INPUT_REFUSALS: Readonly<Record<string, { readonly path: string; readonly message: string }>> = {
  invalid_integration_access_key: { path: "integrationAccessKeyId", message: "Unknown integration access key" },
  missing_integration_access_key: { path: "integrationAccessKeyId", message: "Unknown integration access key" },
  invalid_budget_user: { path: "userId", message: "Unknown user" },
  invalid_budget_role: { path: "roleId", message: "Unknown role" },
  invalid_budget_department: { path: "departmentId", message: "Unknown department" },
  invalid_limits: { path: "", message: "Set at least one limit, each a positive integer" },
  malformed_capability: { path: "capabilityName", message: "Not a valid capability name" },
  invalid_capability_kind: { path: "capabilityKind", message: "Not a valid capability kind" },
  invalid_policy_id: { path: "id", message: "Must be a UUID" },
  invalid_entry_id: { path: "id", message: "Must be a UUID" },
}

export function gatewayStoreRefusal(reasonCode: string): ApiError {
  const input = INPUT_REFUSALS[reasonCode]
  if (input) return validationError(input.path, input.message)
  if (reasonCode === "not_found") return new ApiError(404, "The resource was not found", "not_found")
  if (reasonCode === "client_authority_rejected") return new ApiError(403, "Insufficient permissions", "forbidden")
  if (reasonCode === "missing_trusted_tenant") {
    return new ApiError(503, "Deployment tenant is not configured", "service_unavailable")
  }
  return new ApiError(500, "Internal server error")
}
