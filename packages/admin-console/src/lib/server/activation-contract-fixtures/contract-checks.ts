import { createHash } from "node:crypto"
import { readdirSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { isDeepStrictEqual } from "node:util"
import { z } from "zod"

const FIXTURE_DIR = fileURLToPath(new URL(".", import.meta.url))
const SUM_LINE = /^([0-9a-f]{64}) {2}([A-Za-z0-9._-]+)$/
const COMPARED_KEYWORDS = ["type", "enum", "const", "minLength", "maxLength", "minimum", "maximum", "maxItems"] as const

export function fixtureJsonNames(): string[] {
  return readdirSync(FIXTURE_DIR)
    .filter((name) => name.endsWith(".json"))
    .sort()
}

export function fixtureSha256(name: string): string {
  return createHash("sha256")
    .update(readFileSync(fileURLToPath(new URL(name, import.meta.url))))
    .digest("hex")
}

export function committedSums(): ReadonlyMap<string, string> {
  const text = readFileSync(fileURLToPath(new URL("SHA256SUMS", import.meta.url)), "utf8")
  const lines = text.split("\n").filter((line) => line.length > 0)
  return new Map(
    lines.map((line) => {
      const match = SUM_LINE.exec(line)
      if (!match?.[1] || !match[2]) throw new Error("SHA256SUMS has a malformed line")
      return [match[2], match[1]]
    }),
  )
}

const JsonSchemaNodeSchema: z.ZodType<JsonSchemaNode> = z.lazy(() =>
  z
    .object({
      properties: z.record(z.string(), JsonSchemaNodeSchema).optional(),
      items: JsonSchemaNodeSchema.optional(),
      required: z.array(z.string()).optional(),
    })
    .passthrough(),
)

type JsonSchemaNode = {
  properties?: Record<string, JsonSchemaNode>
  items?: JsonSchemaNode
  required?: string[]
  [keyword: string]: unknown
}

export function parseJsonSchemaNode(value: unknown): JsonSchemaNode {
  return JsonSchemaNodeSchema.parse(value)
}

function keywordDifferences(path: string, wire: JsonSchemaNode, local: JsonSchemaNode): string[] {
  return COMPARED_KEYWORDS.flatMap((keyword) =>
    isDeepStrictEqual(wire[keyword], local[keyword]) ? [] : [`${path}.${keyword}`],
  )
}

function propertyNames(node: JsonSchemaNode): string {
  return Object.keys(node.properties ?? {})
    .sort()
    .join(",")
}

function requiredNames(node: JsonSchemaNode): string {
  return [...(node.required ?? [])].sort().join(",")
}

export function jsonSchemaDifferences(path: string, wire: JsonSchemaNode, local: JsonSchemaNode): string[] {
  const shape = [
    ...(propertyNames(wire) === propertyNames(local) ? [] : [`${path}.properties`]),
    ...(requiredNames(wire) === requiredNames(local) ? [] : [`${path}.required`]),
  ]
  const nested = Object.entries(wire.properties ?? {}).flatMap(([key, child]) => {
    const localChild = local.properties?.[key]
    return localChild ? jsonSchemaDifferences(`${path}.${key}`, child, localChild) : []
  })
  const items = wire.items && local.items ? jsonSchemaDifferences(`${path}[]`, wire.items, local.items) : []
  return [...shape, ...keywordDifferences(path, wire, local), ...nested, ...items]
}

function base64Bytes(value: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(Buffer.from(value, "base64"))
}

export async function openRequestEnvelope(
  privateKeyPkcs8Base64: string,
  envelope: { encryptedKey: string; iv: string; ciphertext: string },
): Promise<string> {
  const privateKey = await crypto.subtle.importKey(
    "pkcs8",
    base64Bytes(privateKeyPkcs8Base64),
    { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    ["decrypt"],
  )
  const aesKeyBytes = await crypto.subtle.decrypt({ name: "RSA-OAEP" }, privateKey, base64Bytes(envelope.encryptedKey))
  const aesKey = await crypto.subtle.importKey("raw", aesKeyBytes, { name: "AES-GCM" }, false, ["decrypt"])
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64Bytes(envelope.iv), tagLength: 128 },
    aesKey,
    base64Bytes(envelope.ciphertext),
  )
  return new TextDecoder().decode(plaintext)
}

export function sha256HexOfText(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex")
}
