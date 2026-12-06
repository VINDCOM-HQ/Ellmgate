export type SiemDeliveryRequest = {
  readonly tenantId: string
  readonly webhookUrl: string
  readonly includeLogs: boolean
  readonly intervalMs: number
}

export type SiemDeliveryResult = {
  readonly pending: boolean
  readonly delivered: number
}

export type SiemExportSchedulerHost = {
  readonly deploymentTenantId: () => Promise<string>
  readonly licensed: (tenantId: string) => Promise<boolean>
  readonly deliverBatch: (request: SiemDeliveryRequest) => Promise<SiemDeliveryResult>
  readonly reportFailure: (tenantId: string, error: unknown) => void
}

export type SiemExportSchedulerModule = {
  readonly runOnce: (host: SiemExportSchedulerHost) => Promise<void>
}
