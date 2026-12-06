export type JsonSchema = { readonly [key: string]: unknown }

export type SchemaIssue = { readonly path: string; readonly message: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/

const SUPPORTED_KEYWORDS = new Set([
  "$ref",
  "type",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "enum",
  "const",
  "oneOf",
  "anyOf",
  "discriminator",
  "minimum",
  "maximum",
  "minLength",
  "maxLength",
  "pattern",
  "minItems",
  "maxItems",
  "format",
  "description",
  "default",
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function typeOf(value: unknown): string {
  if (value === null) return "null"
  if (Array.isArray(value)) return "array"
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number"
  return typeof value
}

function matchesType(value: unknown, expected: string): boolean {
  const actual = typeOf(value)
  return actual === expected || (expected === "number" && actual === "integer")
}

function deepEqual(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

export function unsupportedKeywords(schema: unknown, at = "#"): string[] {
  if (Array.isArray(schema)) return schema.flatMap((item, index) => unsupportedKeywords(item, `${at}/${index}`))
  if (!isRecord(schema)) return []
  const own = Object.keys(schema)
    .filter((key) => !SUPPORTED_KEYWORDS.has(key))
    .map((key) => `${at}/${key}`)
  const nested = [
    ...(isRecord(schema.properties)
      ? Object.entries(schema.properties).flatMap(([key, child]) =>
          unsupportedKeywords(child, `${at}/properties/${key}`),
        )
      : []),
    ...(isRecord(schema.items) ? unsupportedKeywords(schema.items, `${at}/items`) : []),
    ...(isRecord(schema.additionalProperties)
      ? unsupportedKeywords(schema.additionalProperties, `${at}/additionalProperties`)
      : []),
    ...(Array.isArray(schema.oneOf) ? unsupportedKeywords(schema.oneOf, `${at}/oneOf`) : []),
    ...(Array.isArray(schema.anyOf) ? unsupportedKeywords(schema.anyOf, `${at}/anyOf`) : []),
  ]
  return [...own, ...nested]
}

export function createValidator(schemas: Readonly<Record<string, unknown>>) {
  function resolve(ref: string): JsonSchema {
    const prefix = "#/components/schemas/"
    if (!ref.startsWith(prefix)) throw new Error(`unsupported $ref ${ref}`)
    const target = schemas[ref.slice(prefix.length)]
    if (!isRecord(target)) throw new Error(`unresolved $ref ${ref}`)
    return target
  }

  function checkScalar(schema: JsonSchema, value: unknown, path: string): SchemaIssue[] {
    const issue = (message: string): SchemaIssue[] => [{ path, message }]
    if ("const" in schema && !deepEqual(schema.const, value))
      return issue(`expected const ${JSON.stringify(schema.const)}`)
    if (Array.isArray(schema.enum) && !schema.enum.some((option) => deepEqual(option, value))) {
      return issue(`expected one of ${JSON.stringify(schema.enum)}`)
    }
    if (typeof value === "string") {
      if (typeof schema.minLength === "number" && value.length < schema.minLength) return issue("string too short")
      if (typeof schema.maxLength === "number" && value.length > schema.maxLength) return issue("string too long")
      if (typeof schema.pattern === "string" && !new RegExp(schema.pattern, "u").test(value))
        return issue(`does not match ${schema.pattern}`)
      if (schema.format === "uuid" && !UUID.test(value)) return issue("not a uuid")
      if (schema.format === "date-time" && !DATE_TIME.test(value)) return issue("not a date-time")
    }
    if (typeof value === "number") {
      if (typeof schema.minimum === "number" && value < schema.minimum) return issue(`below minimum ${schema.minimum}`)
      if (typeof schema.maximum === "number" && value > schema.maximum) return issue(`above maximum ${schema.maximum}`)
    }
    return []
  }

  function checkObject(schema: JsonSchema, value: Record<string, unknown>, path: string): SchemaIssue[] {
    const properties = isRecord(schema.properties) ? schema.properties : {}
    const required = Array.isArray(schema.required)
      ? schema.required.filter((key): key is string => typeof key === "string")
      : []
    const missing = required
      .filter((key) => !(key in value))
      .map((key) => ({ path, message: `missing required ${key}` }))
    const extra = Object.entries(value).flatMap(([key, child]): SchemaIssue[] => {
      const childPath = `${path}/${key}`
      if (key in properties) return validate(properties[key], child, childPath)
      if (schema.additionalProperties === false) return [{ path: childPath, message: "unexpected property" }]
      if (isRecord(schema.additionalProperties)) return validate(schema.additionalProperties, child, childPath)
      return []
    })
    return [...missing, ...extra]
  }

  function checkArray(schema: JsonSchema, value: unknown[], path: string): SchemaIssue[] {
    const bounds: SchemaIssue[] = [
      ...(typeof schema.minItems === "number" && value.length < schema.minItems
        ? [{ path, message: "too few items" }]
        : []),
      ...(typeof schema.maxItems === "number" && value.length > schema.maxItems
        ? [{ path, message: "too many items" }]
        : []),
    ]
    const items = schema.items
    return isRecord(items)
      ? [...bounds, ...value.flatMap((item, index) => validate(items, item, `${path}/${index}`))]
      : bounds
  }

  function checkDiscriminator(schema: JsonSchema, value: unknown, path: string): SchemaIssue[] {
    const discriminator = schema.discriminator
    if (!isRecord(discriminator) || typeof discriminator.propertyName !== "string" || !isRecord(discriminator.mapping))
      return []
    if (!isRecord(value)) return [{ path, message: "discriminated value must be an object" }]
    const tag = value[discriminator.propertyName]
    const target = typeof tag === "string" ? discriminator.mapping[tag] : undefined
    if (typeof target !== "string")
      return [{ path, message: `unknown ${discriminator.propertyName} ${JSON.stringify(tag)}` }]
    return validate({ $ref: target }, value, path)
  }

  function checkUnion(schema: JsonSchema, value: unknown, path: string): SchemaIssue[] {
    if (isRecord(schema.discriminator)) return checkDiscriminator(schema, value, path)
    if (Array.isArray(schema.oneOf)) {
      const passing = schema.oneOf.filter((option) => validate(option, value, path).length === 0).length
      return passing === 1 ? [] : [{ path, message: `matches ${passing} oneOf branches, expected exactly 1` }]
    }
    if (Array.isArray(schema.anyOf)) {
      return schema.anyOf.some((option) => validate(option, value, path).length === 0)
        ? []
        : [{ path, message: "matches no anyOf branch" }]
    }
    return []
  }

  function validate(schema: unknown, value: unknown, path = ""): SchemaIssue[] {
    if (!isRecord(schema)) return []
    if (typeof schema.$ref === "string") return validate(resolve(schema.$ref), value, path)
    if (Array.isArray(schema.oneOf) || Array.isArray(schema.anyOf)) return checkUnion(schema, value, path)
    const types = Array.isArray(schema.type) ? schema.type : typeof schema.type === "string" ? [schema.type] : []
    if (types.length > 0 && !types.some((expected) => typeof expected === "string" && matchesType(value, expected))) {
      return [{ path, message: `expected ${types.join(" or ")}, got ${typeOf(value)}` }]
    }
    const scalar = checkScalar(schema, value, path)
    if (scalar.length > 0) return scalar
    if (isRecord(value) && (schema.type === "object" || isRecord(schema.properties)))
      return checkObject(schema, value, path)
    if (Array.isArray(value)) return checkArray(schema, value, path)
    return []
  }

  return { validate, resolve }
}
