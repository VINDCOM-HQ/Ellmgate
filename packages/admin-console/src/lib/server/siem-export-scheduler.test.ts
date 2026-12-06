import { beforeEach, describe, expect, it, mock } from "bun:test"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

let editionPresent = true
let tenantConfigured = true
let features: Record<string, boolean> = {}
const runs: string[] = []

mock.module("#lib/server/enterprise/loaders/siem-export-scheduler.ts", () => ({
  loadSiemExportScheduler: async () => {
    if (!editionPresent) throw new EnterpriseEditionRequired()
    return {
      runOnce: async (host: {
        deploymentTenantId: () => Promise<string>
        licensed: (id: string) => Promise<boolean>
      }) => {
        const tenantId = await host.deploymentTenantId()
        runs.push(`${tenantId}:${await host.licensed(tenantId)}`)
      },
    }
  },
}))
mock.module("./gateway-tenant", () => ({
  configuredDeploymentTenant: async () => ({ id: "deployment" }),
  findDeploymentTenant: async () => (tenantConfigured ? { id: "deployment" } : null),
}))
mock.module("#lib/server/license-features.ts", () => ({
  getEffectiveLicenseContext: async () => ({ features }),
  hasLicenseFeature: (ctx: { features: Record<string, boolean> }, feature: string) => ctx.features[feature] === true,
}))
const batches: Array<Record<string, unknown>> = []
let secretMissing = false
mock.module("./siem-export-queue", () => ({
  deliverSiemBatch: async (config: Record<string, unknown>) => {
    batches.push(config)
    return { pending: false, delivered: 0 }
  },
}))
mock.module("./siem-signing-secret", () => ({
  openSiemSigningSecret: async (tenantId: string) => {
    if (secretMissing) throw new Error("siem_signing_secret_missing")
    return `whsec_for_${tenantId}`
  },
}))

const scheduler = await import("./siem-export-scheduler")

describe("SIEM export scheduler shell", () => {
  beforeEach(() => {
    editionPresent = true
    tenantConfigured = true
    features = {}
    runs.length = 0
    batches.length = 0
    secretMissing = false
    scheduler.stopSiemExportScheduler()
  })

  it("signs each scheduled batch with the tenant's stored signing secret", async () => {
    const request = { tenantId: "deployment", webhookUrl: "https://siem.example/x", includeLogs: true, intervalMs: 1 }
    await scheduler.siemExportSchedulerHost.deliverBatch(request)
    expect(batches).toEqual([{ ...request, signingSecret: "whsec_for_deployment" }])
  })

  it("fails the batch without delivering when no signing secret exists", async () => {
    secretMissing = true
    const request = { tenantId: "deployment", webhookUrl: "https://siem.example/x", includeLogs: true, intervalMs: 1 }
    await expect(scheduler.siemExportSchedulerHost.deliverBatch(request)).rejects.toThrow("siem_signing_secret_missing")
    expect(batches).toHaveLength(0)
  })

  it("runs the Enterprise scheduler with the licence check bound to siemExport and auditExport", async () => {
    features = { siemExport: true, auditExport: true }
    await scheduler.processSiemExports()
    features = { siemExport: true }
    await scheduler.processSiemExports()
    expect(runs).toEqual(["deployment:true", "deployment:false"])
  })

  it("does nothing before setup has created the deployment tenant", async () => {
    tenantConfigured = false
    features = { siemExport: true, auditExport: true }
    await expect(scheduler.processSiemExports()).resolves.toBeUndefined()
    expect(runs).toEqual([])
  })

  it("returns quietly when the Enterprise package is absent", async () => {
    editionPresent = false
    await expect(scheduler.processSiemExports()).resolves.toBeUndefined()
    expect(runs).toEqual([])
  })
})
