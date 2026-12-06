export const AUDIT_SOURCES = ["admin", "device", "gateway"] as const

export type AuditSource = (typeof AUDIT_SOURCES)[number]

export const AUDIT_SOURCE_LABELS: Readonly<Record<AuditSource, string>> = {
  admin: "Console admin",
  device: "Device",
  gateway: "Gateway",
}

export const DEVICE_AUDIT_RESOURCE = "agent_pep"
export const GATEWAY_AUDIT_ACTION_PREFIX = "gateway."
export const GATEWAY_AUDIT_RESOURCE_PREFIX = "gateway_"

export type AuditSourceRow = { readonly action: string; readonly resource: string }

export function auditSourceOf(row: AuditSourceRow): AuditSource {
  if (row.resource === DEVICE_AUDIT_RESOURCE) return "device"
  if (row.action.startsWith(GATEWAY_AUDIT_ACTION_PREFIX) || row.resource.startsWith(GATEWAY_AUDIT_RESOURCE_PREFIX)) {
    return "gateway"
  }
  return "admin"
}
