export interface TenantScopedRow {
  tenantId: string
}

export function filterStorableSpans<T extends TenantScopedRow>(
  rows: ReadonlyArray<T>,
  optedOutTenantIds: ReadonlySet<string>,
): T[] {
  return rows.filter((row) => !optedOutTenantIds.has(row.tenantId))
}
