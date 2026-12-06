import { z } from "zod"
import { encryptWithDekAad, decryptWithDekAad } from "./envelope"

const AAD_DOMAIN_LABEL = "ellmgate:sealed-field:v1"
const MAX_CONTEXT_ENTRIES = 32
const MAX_CONTEXT_KEY_LENGTH = 256
const MAX_CONTEXT_VALUE_LENGTH = 1024
const LENGTH_PREFIX_BYTES = 4

const AAD_KEY_TENANT = "tenant"
const AAD_KEY_MCP_SERVER = "mcp_server"
const AAD_KEY_USER = "user"
const AAD_KEY_PURPOSE = "purpose"

const INVALID_AAD_MAP_MESSAGE = `Invalid sealed field AAD context: expected 1-${MAX_CONTEXT_ENTRIES} entries whose keys and values are non-empty strings`
const INVALID_CONTEXT_MESSAGE = `Invalid sealed field context: expected exactly the tenant, mcpServer, user and purpose identity fields, each a non-empty string of at most ${MAX_CONTEXT_VALUE_LENGTH} characters`

export const SealedFieldAadMapSchema = z
  .record(z.string().min(1).max(MAX_CONTEXT_KEY_LENGTH), z.string().min(1).max(MAX_CONTEXT_VALUE_LENGTH))
  .refine((map) => {
    const size = Object.keys(map).length
    return size > 0 && size <= MAX_CONTEXT_ENTRIES
  })

export type SealedFieldAadMap = z.infer<typeof SealedFieldAadMapSchema>

const SealedFieldIdentityValueSchema = z.string().min(1).max(MAX_CONTEXT_VALUE_LENGTH)

export const SealedFieldContextSchema = z.strictObject({
  tenant: SealedFieldIdentityValueSchema,
  mcpServer: SealedFieldIdentityValueSchema,
  user: SealedFieldIdentityValueSchema,
  purpose: SealedFieldIdentityValueSchema,
})

export type SealedFieldContext = z.infer<typeof SealedFieldContextSchema>

export function encodeSealedFieldAad(context: SealedFieldAadMap): Uint8Array {
  const parsed = SealedFieldAadMapSchema.safeParse(context)
  if (!parsed.success) {
    throw new Error(INVALID_AAD_MAP_MESSAGE)
  }

  const encoder = new TextEncoder()
  const entries = Object.entries(parsed.data)
    .map(([key, value]) => ({ key: encoder.encode(key), value: encoder.encode(value) }))
    .sort((left, right) => compareBytes(left.key, right.key))

  const label = encoder.encode(AAD_DOMAIN_LABEL)
  const total = entries.reduce(
    (running, entry) => running + LENGTH_PREFIX_BYTES + entry.key.length + LENGTH_PREFIX_BYTES + entry.value.length,
    label.length + LENGTH_PREFIX_BYTES,
  )

  const aad = new Uint8Array(total)
  aad.set(label, 0)
  let offset = writeUint32BigEndian(aad, label.length, entries.length)
  for (const entry of entries) {
    offset = writeLengthPrefixed(aad, offset, entry.key)
    offset = writeLengthPrefixed(aad, offset, entry.value)
  }

  return aad
}

export function encodeSealedFieldContextAad(context: SealedFieldContext): Uint8Array {
  const parsed = SealedFieldContextSchema.safeParse(context)
  if (!parsed.success) {
    throw new Error(INVALID_CONTEXT_MESSAGE)
  }
  return encodeSealedFieldAad(toSealedFieldAadMap(parsed.data))
}

export async function sealUserField(
  value: Record<string, unknown>,
  dekHex: string,
  context: SealedFieldContext,
): Promise<string> {
  return encryptWithDekAad(value, dekHex, encodeSealedFieldContextAad(context))
}

export async function openUserField<TValue = Record<string, unknown>>(
  ciphertext: string,
  dekHex: string,
  context: SealedFieldContext,
): Promise<TValue> {
  const aad = encodeSealedFieldContextAad(context)
  return decryptWithDekAad<TValue>(ciphertext, dekHex, aad)
}

function toSealedFieldAadMap(context: SealedFieldContext): SealedFieldAadMap {
  return {
    [AAD_KEY_TENANT]: context.tenant,
    [AAD_KEY_MCP_SERVER]: context.mcpServer,
    [AAD_KEY_USER]: context.user,
    [AAD_KEY_PURPOSE]: context.purpose,
  }
}

function writeLengthPrefixed(target: Uint8Array, offset: number, bytes: Uint8Array): number {
  const next = writeUint32BigEndian(target, offset, bytes.length)
  target.set(bytes, next)
  return next + bytes.length
}

function writeUint32BigEndian(target: Uint8Array, offset: number, value: number): number {
  target[offset] = (value >>> 24) & 0xff
  target[offset + 1] = (value >>> 16) & 0xff
  target[offset + 2] = (value >>> 8) & 0xff
  target[offset + 3] = value & 0xff
  return offset + LENGTH_PREFIX_BYTES
}

function compareBytes(left: Uint8Array, right: Uint8Array): number {
  const shared = Math.min(left.length, right.length)
  for (let index = 0; index < shared; index++) {
    const leftByte = left[index] ?? 0
    const rightByte = right[index] ?? 0
    if (leftByte !== rightByte) return leftByte - rightByte
  }
  return left.length - right.length
}
