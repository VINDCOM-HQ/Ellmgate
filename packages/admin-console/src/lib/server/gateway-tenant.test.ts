import { beforeEach, describe, expect, mock, test } from "bun:test"

const TENANT = "a0000000-0000-4000-8000-000000000001"
const DIRECTORY = "b0000000-0000-4000-8000-000000000001"
const ENTRA_DIRECTORY = "b0000000-0000-4000-8000-000000000002"
const FOREIGN = "c0000000-0000-4000-8000-000000000099"
let tenants: Array<{ id: string; idpDirectoryId: string; entraDirectoryId: string }> = []
mock.module("#db", () => ({
  db: () => ({ select: () => ({ from: () => ({ where: () => ({ limit: async () => tenants }) }) }) }),
}))
const { assertDeploymentTenant, gatewayDeploymentTenantId, resolveDeploymentTenantFromDirectory } = await import(
  "./gateway-tenant"
)

beforeEach(() => {
  tenants = [{ id: TENANT, idpDirectoryId: DIRECTORY, entraDirectoryId: ENTRA_DIRECTORY }]
})

describe("the deployment tenant the gateway acts for", () => {
  test("is derived on the server from the configured deployment tenant", async () => {
    expect(await gatewayDeploymentTenantId()).toBe(TENANT)
  })

  test("fails closed before a deployment tenant is configured", async () => {
    tenants = []
    await expect(gatewayDeploymentTenantId()).rejects.toMatchObject({ status: 503 })
  })
})

describe("asserting a console tenant id is the deployment tenant", () => {
  test("accepts the deployment tenant id", async () => {
    expect(await assertDeploymentTenant(TENANT)).toBe(TENANT)
  })

  test("refuses an IdP directory id, which is not a console tenant id", async () => {
    await expect(assertDeploymentTenant(DIRECTORY)).rejects.toMatchObject({ status: 403 })
    await expect(assertDeploymentTenant(ENTRA_DIRECTORY)).rejects.toMatchObject({ status: 403 })
  })

  test("refuses a foreign-tenant negative control", async () => {
    await expect(assertDeploymentTenant(FOREIGN)).rejects.toMatchObject({ status: 403 })
  })
})

describe("mapping an IdP directory id to the deployment tenant", () => {
  test("accepts the configured IdP or Entra directory id, case-insensitively", async () => {
    expect(await resolveDeploymentTenantFromDirectory(DIRECTORY)).toBe(TENANT)
    expect(await resolveDeploymentTenantFromDirectory(ENTRA_DIRECTORY.toUpperCase())).toBe(TENANT)
  })

  test("refuses the console tenant id, which is not an IdP directory id", async () => {
    await expect(resolveDeploymentTenantFromDirectory(TENANT)).rejects.toMatchObject({ status: 403 })
  })

  test("refuses a foreign-tenant negative control without provisioning it", async () => {
    await expect(resolveDeploymentTenantFromDirectory(FOREIGN)).rejects.toMatchObject({ status: 403 })
  })

  test("refuses an empty directory id", async () => {
    await expect(resolveDeploymentTenantFromDirectory("  ")).rejects.toMatchObject({ status: 400 })
  })

  test("fails closed before a deployment tenant is configured", async () => {
    tenants = []
    await expect(resolveDeploymentTenantFromDirectory(DIRECTORY)).rejects.toMatchObject({ status: 503 })
  })
})
