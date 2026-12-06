import { getTableConfig, type PgColumn, type PgTable } from "drizzle-orm/pg-core"
import type { SealedFieldFamilies } from "@vindcom/platform-core/enterprise-contracts/sealed-field-families"
import { sealedFieldEnvelope, type SealedFieldFamily } from "#lib/server/sealed-field-families.ts"

export type SealedFieldFamilyDescriptor = SealedFieldFamilies.Descriptor

export type DescriptorColumns = {
  readonly table: PgTable
  readonly id: PgColumn
  readonly tenant: PgColumn
  readonly sealed: PgColumn
  readonly context?: readonly PgColumn[]
}

export class SealedFieldContextMissingError extends Error {
  constructor() {
    super("A sealed field row is missing a value its additional authenticated data needs")
    this.name = "SealedFieldContextMissingError"
  }
}

export function requiredContext(row: SealedFieldFamilies.RowContext, column: string): string {
  const value = row[column]
  if (value === null || value === undefined || value.length === 0) throw new SealedFieldContextMissingError()
  return value
}

export function describeFamily(
  family: SealedFieldFamily,
  columns: DescriptorColumns,
  aad: SealedFieldFamilyDescriptor["aad"],
): SealedFieldFamilyDescriptor {
  return {
    family,
    table: getTableConfig(columns.table).name,
    idColumn: columns.id.name,
    tenantColumn: columns.tenant.name,
    column: columns.sealed.name,
    envelope: sealedFieldEnvelope(family),
    contextColumns: (columns.context ?? []).map((column) => column.name),
    aad,
  }
}
