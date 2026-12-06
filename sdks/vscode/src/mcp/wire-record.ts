export type WireRecord = Readonly<Record<string, unknown>>

export function asRecord(value: unknown): WireRecord | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined
  return value as WireRecord
}

export function ownField(value: WireRecord, key: string): unknown {
  return Object.getOwnPropertyDescriptor(value, key)?.value
}

export function stringField(value: WireRecord, key: string): string {
  const field = ownField(value, key)
  return typeof field === "string" ? field.trim() : ""
}

export function numberField(value: WireRecord, key: string): number {
  const field = ownField(value, key)
  return typeof field === "number" && Number.isFinite(field) && field >= 0 ? Math.floor(field) : 0
}
