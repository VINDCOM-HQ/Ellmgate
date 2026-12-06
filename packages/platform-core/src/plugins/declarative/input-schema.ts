import type { InputParam, ScalarValue } from "./schema"

export interface JsonSchema {
  type: "object"
  properties: Record<string, Record<string, unknown>>
  required: string[]
  additionalProperties: false
}

export function compileInputSchema(input: Record<string, InputParam> | undefined): JsonSchema {
  const properties: Record<string, Record<string, unknown>> = {}
  const required: string[] = []
  for (const [name, param] of Object.entries(input ?? {})) {
    const property: Record<string, unknown> = { type: jsonType(param.type) }
    if (param.description) property.description = param.description
    if (param.enum) property.enum = param.enum
    properties[name] = property
    if (param.required) required.push(name)
  }
  return { type: "object", properties, required, additionalProperties: false }
}

function jsonType(type: InputParam["type"]): string {
  return type === "integer" ? "integer" : type
}

export interface ValidationResult {
  ok: boolean
  values: Record<string, ScalarValue>
  errors: string[]
}

export function validateArgs(
  input: Record<string, InputParam> | undefined,
  args: Record<string, unknown>,
): ValidationResult {
  const spec = input ?? {}
  const values: Record<string, ScalarValue> = {}
  const errors: string[] = []

  for (const key of Object.keys(args)) {
    if (!Object.prototype.hasOwnProperty.call(spec, key)) {
      errors.push(`unexpected argument "${key}"`)
    }
  }

  for (const [name, param] of Object.entries(spec)) {
    const provided = Object.prototype.hasOwnProperty.call(args, name) ? args[name] : undefined
    if (provided === undefined || provided === null) {
      if (param.default !== undefined) {
        values[name] = param.default
      } else if (param.required) {
        errors.push(`missing required argument "${name}"`)
      }
      continue
    }
    const coerced = coerce(provided, param.type)
    if (coerced === undefined) {
      errors.push(`argument "${name}" must be a ${param.type}`)
      continue
    }
    if (param.enum && typeof coerced === "string" && !param.enum.includes(coerced)) {
      errors.push(`argument "${name}" must be one of ${param.enum.join(", ")}`)
      continue
    }
    values[name] = coerced
  }

  return { ok: errors.length === 0, values, errors }
}

function coerce(value: unknown, type: InputParam["type"]): ScalarValue | undefined {
  switch (type) {
    case "string":
      return typeof value === "string" ? value : undefined
    case "boolean":
      if (typeof value === "boolean") return value
      if (value === "true") return true
      if (value === "false") return false
      return undefined
    case "number":
    case "integer": {
      const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN
      if (!Number.isFinite(n)) return undefined
      if (type === "integer" && !Number.isInteger(n)) return undefined
      return n
    }
  }
}
