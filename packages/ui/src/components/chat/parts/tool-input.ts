export type ToolRecord = Record<string, unknown>

export function textField(record: ToolRecord | undefined, key: string): string | undefined {
  const value = record?.[key]
  return typeof value === "string" ? value : undefined
}

export function scalarField(record: ToolRecord | undefined, key: string): string | number | undefined {
  const value = record?.[key]
  return typeof value === "string" || typeof value === "number" ? value : undefined
}

export function listField(record: ToolRecord | undefined, key: string): unknown[] | undefined {
  const value = record?.[key]
  return Array.isArray(value) ? value : undefined
}
