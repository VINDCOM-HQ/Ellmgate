import { ApiError } from "@vindcom/platform-core/http/api-error"

export const FOREIGN_DEPLOYMENT_TENANT = "foreign_deployment_tenant"
export const FOREIGN_DEPLOYMENT_TENANT_MESSAGE = "This directory belongs to another deployment"

export function foreignDeploymentTenant(): ApiError {
  return new ApiError(403, FOREIGN_DEPLOYMENT_TENANT_MESSAGE, FOREIGN_DEPLOYMENT_TENANT)
}
