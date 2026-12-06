import { HouseTimestamp } from "../schemas/house-timestamp"

const NUMERIC_TYPES = new Set(["integer", "number"])

function record(node: unknown): Record<string, unknown> | null {
  return node !== null && typeof node === "object" && !Array.isArray(node) ? (node as Record<string, unknown>) : null
}

function admitsNumber(node: unknown): boolean {
  const schema = record(node)
  if (!schema) return false
  const types = Array.isArray(schema.type) ? schema.type : [schema.type]
  if (types.some((type) => typeof type === "string" && NUMERIC_TYPES.has(type))) return true
  return ["anyOf", "oneOf", "allOf"].some((key) => {
    const options = schema[key]
    return Array.isArray(options) && options.some(admitsNumber)
  })
}

export function numericTimestampFields(node: unknown, where: string): string[] {
  if (Array.isArray(node)) return node.flatMap((item, index) => numericTimestampFields(item, `${where}[${index}]`))
  const schema = record(node)
  if (!schema) return []
  const properties = record(schema.properties)
  const own = properties
    ? Object.entries(properties)
        .filter(([key, value]) => HouseTimestamp.FIELD_NAME.test(key) && admitsNumber(value))
        .map(([key]) => `${where}.${key}`)
    : []
  return [...own, ...Object.entries(schema).flatMap(([key, value]) => numericTimestampFields(value, `${where}/${key}`))]
}
