import path from "node:path"
import { format } from "prettier"
import z from "zod"

export const OPENAPI_PATH = path.join(import.meta.dir, "..", "..", "gateway-api-rs", "contract", "openapi.v1.json")
export const FIXTURES_DIR = path.join(import.meta.dir, "..", "..", "gateway-api-rs", "contract", "fixtures")
export const OUTPUT_PATH = path.join(import.meta.dir, "..", "src", "gateway-api", "schemas.gen.ts")

const REF_PREFIX = "#/components/schemas/"
const PRETTIER_OPTIONS = { parser: "typescript", printWidth: 120, semi: false } as const

type JsonSchema = {
  $ref?: string
  type?: string | string[]
  format?: string
  const?: string | number | boolean
  enum?: Array<string | number>
  properties?: Record<string, JsonSchema>
  required?: string[]
  additionalProperties?: boolean | JsonSchema
  items?: JsonSchema
  oneOf?: JsonSchema[]
  anyOf?: JsonSchema[]
  minimum?: number
  maximum?: number
  minItems?: number
  maxItems?: number
  minLength?: number
  maxLength?: number
  pattern?: string
}

const JsonSchemaNode: z.ZodType<JsonSchema> = z.lazy(() =>
  z.looseObject({
    $ref: z.string().optional(),
    type: z.union([z.string(), z.array(z.string())]).optional(),
    format: z.string().optional(),
    const: z.union([z.string(), z.number(), z.boolean()]).optional(),
    enum: z.array(z.union([z.string(), z.number()])).optional(),
    properties: z.record(z.string(), JsonSchemaNode).optional(),
    required: z.array(z.string()).optional(),
    additionalProperties: z.union([z.boolean(), JsonSchemaNode]).optional(),
    items: JsonSchemaNode.optional(),
    oneOf: z.array(JsonSchemaNode).optional(),
    anyOf: z.array(JsonSchemaNode).optional(),
    minimum: z.number().optional(),
    maximum: z.number().optional(),
    minItems: z.number().int().nonnegative().optional(),
    maxItems: z.number().int().nonnegative().optional(),
    minLength: z.number().int().nonnegative().optional(),
    maxLength: z.number().int().nonnegative().optional(),
    pattern: z.string().optional(),
  }),
)

const Document = z.looseObject({
  components: z.looseObject({ schemas: z.record(z.string(), JsonSchemaNode) }),
  "x-ellmgate-turn-events": z.array(z.string()),
  "x-ellmgate-turn-notice-suffix": z.string().regex(/^\.[a-z]+$/),
})

export type GatewayApiDocument = z.infer<typeof Document>

export function parseDocument(value: unknown): GatewayApiDocument {
  return Document.parse(value)
}

function refName(ref: string): string {
  if (!ref.startsWith(REF_PREFIX)) throw new Error(`unsupported reference ${ref}`)
  return ref.slice(REF_PREFIX.length)
}

function references(schema: JsonSchema): string[] {
  const own = schema.$ref ? [refName(schema.$ref)] : []
  const children = [
    ...Object.values(schema.properties ?? {}),
    ...(schema.items ? [schema.items] : []),
    ...(typeof schema.additionalProperties === "object" ? [schema.additionalProperties] : []),
    ...(schema.oneOf ?? []),
    ...(schema.anyOf ?? []),
  ]
  return [...own, ...children.flatMap(references)]
}

function ordered(schemas: Record<string, JsonSchema>): string[] {
  const done: string[] = []
  const visiting = new Set<string>()
  const visit = (name: string): void => {
    if (done.includes(name)) return
    if (visiting.has(name)) throw new Error(`recursive schema ${name} is not supported`)
    const schema = schemas[name]
    if (!schema) throw new Error(`schema ${name} is referenced but not defined`)
    visiting.add(name)
    references(schema).forEach(visit)
    visiting.delete(name)
    done.push(name)
  }
  Object.keys(schemas).sort().forEach(visit)
  return done
}

function literal(value: string | number | boolean): string {
  return JSON.stringify(value)
}

function stringSchema(schema: JsonSchema): string {
  if (schema.format === "uuid") return "z.uuid()"
  if (schema.format === "date-time") return "z.iso.datetime()"
  const minimum = schema.minLength === undefined ? "" : `.min(${schema.minLength})`
  const maximum = schema.maxLength === undefined ? "" : `.max(${schema.maxLength})`
  const pattern = schema.pattern === undefined ? "" : `.regex(new RegExp(${JSON.stringify(schema.pattern)}))`
  return `z.string()${minimum}${maximum}${pattern}`
}

function integerSchema(schema: JsonSchema): string {
  const minimum = schema.minimum === undefined ? "" : `.min(${schema.minimum})`
  const maximum = schema.maximum === undefined ? "" : `.max(${schema.maximum})`
  return `z.number().int()${minimum}${maximum}`
}

function arraySchema(schema: JsonSchema): string {
  const minimum = schema.minItems === undefined ? "" : `.min(${schema.minItems})`
  const maximum = schema.maxItems === undefined ? "" : `.max(${schema.maxItems})`
  return `z.array(${convert(schema.items ?? {})})${minimum}${maximum}`
}

function objectSchema(schema: JsonSchema): string {
  const properties = schema.properties ?? {}
  const keys = Object.keys(properties)
  const extra = schema.additionalProperties
  if (keys.length === 0 && extra !== undefined && extra !== false) {
    return `z.record(z.string(), ${extra === true ? "z.json()" : convert(extra)})`
  }
  const required = new Set(schema.required ?? [])
  const fields = keys.map((key) => {
    const value = convert(properties[key] ?? {})
    return `${JSON.stringify(key)}: ${required.has(key) ? value : `${value}.optional()`}`
  })
  const factory = extra === false ? "z.strictObject" : "z.object"
  return `${factory}({ ${fields.join(", ")} })`
}

function discriminator(variants: JsonSchema[]): string | null {
  const keys = variants.map(
    (variant) => Object.entries(variant.properties ?? {}).find(([, property]) => property.const !== undefined)?.[0],
  )
  const first = keys[0]
  return first && keys.every((key) => key === first) ? first : null
}

function unionSchema(variants: JsonSchema[]): string {
  const members = variants.map(convert).join(", ")
  const key = discriminator(variants)
  return key ? `z.discriminatedUnion(${JSON.stringify(key)}, [${members}])` : `z.union([${members}])`
}

function typedSchema(type: string, schema: JsonSchema): string {
  switch (type) {
    case "string":
      return stringSchema(schema)
    case "integer":
      return integerSchema(schema)
    case "number":
      return "z.number()"
    case "boolean":
      return "z.boolean()"
    case "null":
      return "z.null()"
    case "array":
      return arraySchema(schema)
    case "object":
      return objectSchema(schema)
    default:
      throw new Error(`unsupported schema type ${type}`)
  }
}

function convert(schema: JsonSchema): string {
  if (schema.$ref) return refName(schema.$ref)
  if (schema.const !== undefined) return `z.literal(${literal(schema.const)})`
  if (schema.enum) return `z.enum([${schema.enum.map((value) => literal(value)).join(", ")}])`
  if (schema.oneOf) return unionSchema(schema.oneOf)
  if (schema.anyOf) return unionSchema(schema.anyOf)
  if (Array.isArray(schema.type)) {
    const types = schema.type.filter((type) => type !== "null")
    const base =
      types.length === 1
        ? typedSchema(types[0] ?? "", schema)
        : `z.union([${types.map((type) => typedSchema(type, schema)).join(", ")}])`
    return schema.type.includes("null") ? `${base}.nullable()` : base
  }
  if (schema.type) return typedSchema(schema.type, schema)
  return "z.json()"
}

export async function generate(document: GatewayApiDocument): Promise<string> {
  const schemas = document.components.schemas
  const declarations = ordered(schemas).flatMap((name) => [
    `export const ${name} = ${convert(schemas[name] ?? {})}`,
    `export type ${name} = z.infer<typeof ${name}>`,
  ])
  const { "x-ellmgate-turn-events": turnEvents, "x-ellmgate-turn-notice-suffix": turnNoticeSuffix } = document
  const names = `export const TURN_EVENT_NAMES = ${JSON.stringify(turnEvents)} as const`
  const noticeSuffix = `export const TURN_NOTICE_SUFFIX = ${JSON.stringify(turnNoticeSuffix)}`
  const source = [`import z from "zod"`, ...declarations, names, noticeSuffix].join("\n\n")
  return format(source, PRETTIER_OPTIONS)
}

export async function readDocument(): Promise<GatewayApiDocument> {
  return parseDocument(JSON.parse(await Bun.file(OPENAPI_PATH).text()))
}

if (import.meta.main) {
  await Bun.write(OUTPUT_PATH, await generate(await readDocument()))
  process.stdout.write(`wrote ${OUTPUT_PATH}\n`)
}
