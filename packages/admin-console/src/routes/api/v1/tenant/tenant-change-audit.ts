export type TenantChangeAction = "tenant.enable" | "tenant.disable" | "tenant.update"

export function tenantChangeAction(change: Readonly<Record<string, unknown>>): TenantChangeAction {
  if (typeof change.enabled !== "boolean") return "tenant.update"
  return change.enabled ? "tenant.enable" : "tenant.disable"
}

export function requestedTenantFields(change: Readonly<Record<string, unknown>>): string[] {
  return Object.keys(change)
    .filter((key) => change[key] !== undefined)
    .sort()
}
