import { z } from "zod"

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }

export const MAX_CANONICAL_DEPTH = 128

export class CanonicalJsonError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "CanonicalJsonError"
  }
}

const TEXT_ENCODER = new TextEncoder()

const TWO_CHARACTER_ESCAPES: ReadonlyMap<number, string> = new Map([
  [0x08, "\\b"],
  [0x09, "\\t"],
  [0x0a, "\\n"],
  [0x0c, "\\f"],
  [0x0d, "\\r"],
  [0x22, '\\"'],
  [0x5c, "\\\\"],
])

const HIGH_SURROGATE_START = 0xd800
const HIGH_SURROGATE_END = 0xdbff
const LOW_SURROGATE_START = 0xdc00
const LOW_SURROGATE_END = 0xdfff

export function formatJsonNumber(value: number): string {
  if (!Number.isFinite(value)) {
    throw new CanonicalJsonError("canonical JSON cannot represent a non-finite number")
  }
  return String(value)
}

export function encodeJsonString(value: string): string {
  const parts: string[] = ['"']
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index)
    if (unit >= HIGH_SURROGATE_START && unit <= HIGH_SURROGATE_END) {
      const low = index + 1 < value.length ? value.charCodeAt(index + 1) : 0
      if (low < LOW_SURROGATE_START || low > LOW_SURROGATE_END) {
        throw new CanonicalJsonError("canonical JSON cannot represent an unpaired high surrogate")
      }
      parts.push(value.slice(index, index + 2))
      index += 1
      continue
    }
    if (unit >= LOW_SURROGATE_START && unit <= LOW_SURROGATE_END) {
      throw new CanonicalJsonError("canonical JSON cannot represent an unpaired low surrogate")
    }
    const escape = TWO_CHARACTER_ESCAPES.get(unit)
    if (escape !== undefined) {
      parts.push(escape)
      continue
    }
    if (unit < 0x20) {
      parts.push(`\\u${unit.toString(16).padStart(4, "0")}`)
      continue
    }
    parts.push(value.charAt(index))
  }
  parts.push('"')
  return parts.join("")
}

function compareUtf8Bytes(left: Uint8Array, right: Uint8Array): number {
  const shared = Math.min(left.length, right.length)
  for (let index = 0; index < shared; index += 1) {
    const leftByte = left[index] ?? 0
    const rightByte = right[index] ?? 0
    if (leftByte !== rightByte) return leftByte - rightByte
  }
  return left.length - right.length
}

function isPlainObject(value: object): boolean {
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function writeObject(value: object, parts: string[], depth: number): void {
  const members = Object.entries(value).map(([key, member]) => ({
    encodedKey: encodeJsonString(key),
    keyBytes: TEXT_ENCODER.encode(key),
    member,
  }))
  members.sort((left, right) => compareUtf8Bytes(left.keyBytes, right.keyBytes))
  parts.push("{")
  for (let index = 0; index < members.length; index += 1) {
    const entry = members[index]
    if (entry === undefined) continue
    if (index > 0) parts.push(",")
    parts.push(entry.encodedKey, ":")
    writeValue(entry.member, parts, depth + 1)
  }
  parts.push("}")
}

function writeArray(value: readonly unknown[], parts: string[], depth: number): void {
  parts.push("[")
  for (let index = 0; index < value.length; index += 1) {
    if (index > 0) parts.push(",")
    writeValue(value[index], parts, depth + 1)
  }
  parts.push("]")
}

function writeValue(value: unknown, parts: string[], depth: number): void {
  if (depth > MAX_CANONICAL_DEPTH) {
    throw new CanonicalJsonError(`canonical JSON nesting exceeds the ${MAX_CANONICAL_DEPTH} level limit`)
  }
  if (value === null) {
    parts.push("null")
    return
  }
  switch (typeof value) {
    case "boolean":
      parts.push(value ? "true" : "false")
      return
    case "number":
      parts.push(formatJsonNumber(value))
      return
    case "string":
      parts.push(encodeJsonString(value))
      return
    case "object":
      break
    default:
      throw new CanonicalJsonError(`canonical JSON cannot represent a value of type ${typeof value}`)
  }
  if (Array.isArray(value)) {
    writeArray(value, parts, depth)
    return
  }
  if (!isPlainObject(value)) {
    throw new CanonicalJsonError("canonical JSON accepts only plain objects, arrays and JSON scalars")
  }
  writeObject(value, parts, depth)
}

export function canonicalJsonText(value: unknown): string {
  const parts: string[] = []
  writeValue(value, parts, 0)
  return parts.join("")
}

export function canonicalJsonBytes(value: unknown): Uint8Array {
  return TEXT_ENCODER.encode(canonicalJsonText(value))
}

function toHex(bytes: Uint8Array): string {
  let hex = ""
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, "0")
  }
  return hex
}

export async function canonicalJsonDigest(value: unknown): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(canonicalJsonBytes(value)))
  return toHex(new Uint8Array(digest))
}

const JsonPayloadSchema = z.custom<JsonValue>((value) => value !== undefined, {
  message: "expected a JSON value",
})

export const McpToolDefinitionSchema = z.object({
  name: z.string(),
  title: z.string().nullish(),
  description: z.string().nullish(),
  inputSchema: JsonPayloadSchema,
  outputSchema: JsonPayloadSchema.nullish(),
  annotations: JsonPayloadSchema.nullish(),
  requiresUserInteraction: z.boolean(),
})

export type McpToolDefinition = z.infer<typeof McpToolDefinitionSchema>

export interface McpToolHashes {
  readonly definitionHash: string
  readonly descriptionHash: string
  readonly legacyDefinitionHash: string
}

function present<T>(value: T | null | undefined): value is T {
  return value !== null && value !== undefined
}

export const ANNOTATIONS_TITLE_KEY = "title"

interface SplitAnnotations {
  readonly hints: JsonValue | undefined
  readonly displayTitle: string | undefined
}

function splitAnnotations(annotations: JsonValue | null | undefined): SplitAnnotations {
  if (!present(annotations)) return { hints: undefined, displayTitle: undefined }
  if (typeof annotations !== "object" || Array.isArray(annotations)) {
    return { hints: annotations, displayTitle: undefined }
  }
  const displayTitle = annotations[ANNOTATIONS_TITLE_KEY]
  if (typeof displayTitle !== "string") return { hints: annotations, displayTitle: undefined }
  const hints = Object.fromEntries(Object.entries(annotations).filter(([key]) => key !== ANNOTATIONS_TITLE_KEY))
  return { hints, displayTitle }
}

function legacyDefinitionObject(tool: McpToolDefinition): Record<string, JsonValue> {
  const { hints } = splitAnnotations(tool.annotations)
  const named: Record<string, JsonValue> = {
    name: tool.name,
    inputSchema: tool.inputSchema,
    requiresUserInteraction: tool.requiresUserInteraction,
  }
  const withOutputSchema = present(tool.outputSchema) ? { ...named, outputSchema: tool.outputSchema } : named
  return hints === undefined ? withOutputSchema : { ...withOutputSchema, annotations: hints }
}

export function mcpToolDefinitionObject(tool: McpToolDefinition): Record<string, JsonValue> {
  const base = legacyDefinitionObject(tool)
  return present(tool.description) ? { ...base, description: tool.description } : base
}

export function mcpToolDescriptionObject(tool: McpToolDefinition): Record<string, JsonValue> {
  const { displayTitle } = splitAnnotations(tool.annotations)
  const withTitle: Record<string, JsonValue> = present(tool.title) ? { title: tool.title } : {}
  const withDescription = present(tool.description) ? { ...withTitle, description: tool.description } : withTitle
  return displayTitle === undefined ? withDescription : { ...withDescription, annotationsTitle: displayTitle }
}

export async function mcpToolDefinitionHash(tool: unknown): Promise<string> {
  return canonicalJsonDigest(mcpToolDefinitionObject(McpToolDefinitionSchema.parse(tool)))
}

export async function mcpToolLegacyDefinitionHash(tool: unknown): Promise<string> {
  return canonicalJsonDigest(legacyDefinitionObject(McpToolDefinitionSchema.parse(tool)))
}

export async function mcpToolDescriptionHash(tool: unknown): Promise<string> {
  return canonicalJsonDigest(mcpToolDescriptionObject(McpToolDefinitionSchema.parse(tool)))
}

export async function mcpToolHashes(tool: unknown): Promise<McpToolHashes> {
  const parsed = McpToolDefinitionSchema.parse(tool)
  const [definitionHash, descriptionHash, legacyDefinitionHash] = await Promise.all([
    canonicalJsonDigest(mcpToolDefinitionObject(parsed)),
    canonicalJsonDigest(mcpToolDescriptionObject(parsed)),
    canonicalJsonDigest(legacyDefinitionObject(parsed)),
  ])
  return { definitionHash, descriptionHash, legacyDefinitionHash }
}
