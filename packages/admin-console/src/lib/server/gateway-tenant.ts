import { eq } from "drizzle-orm"
import { db } from "#db"
import { tenantTable } from "#schema"
import { ApiError } from "#lib/server/api-utils.ts"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { foreignDeploymentTenant } from "./foreign-deployment-tenant"

export async function findDeploymentTenant() {
  const [tenant] = await db()
    .select({
      id: tenantTable.id,
      idpDirectoryId: tenantTable.idpDirectoryId,
      entraDirectoryId: tenantTable.entraDirectoryId,
    })
    .from(tenantTable)
    .where(eq(tenantTable.isDeploymentTenant, true))
    .limit(1)
  return tenant ?? null
}

export async function configuredDeploymentTenant() {
  const tenant = await findDeploymentTenant()
  if (!tenant) throw new ApiError(503, "Deployment tenant is not configured")
  return tenant
}

export async function gatewayDeploymentTenantId(): Promise<string> {
  const tenant = await configuredDeploymentTenant()
  return tenant.id
}

export async function assertDeploymentTenant(tenantId: string): Promise<string> {
  const tenant = await configuredDeploymentTenant()
  if (tenant.id.toLowerCase() !== tenantId.trim().toLowerCase()) {
    throw foreignDeploymentTenant()
  }
  return tenant.id
}

export async function resolveDeploymentTenantFromDirectory(directoryId: string): Promise<string> {
  const presented = directoryId.trim().toLowerCase()
  if (!presented) {
    throw validationError("tenantId", "Must not be empty")
  }
  const tenant = await configuredDeploymentTenant()
  const directories = [tenant.idpDirectoryId, tenant.entraDirectoryId].filter(Boolean)
  if (!directories.some((value) => value.toLowerCase() === presented)) {
    throw foreignDeploymentTenant()
  }
  return tenant.id
}
