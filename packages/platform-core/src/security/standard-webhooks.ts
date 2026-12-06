import { z } from "zod"

export const STANDARD_WEBHOOK_HEADERS = {
  id: "webhook-id",
  timestamp: "webhook-timestamp",
  signature: "webhook-signature",
} as const

const SECRET_PREFIX = "whsec_"
const GENERATED_SECRET_BYTES = 32
const MIN_SECRET_BYTES = 24
const MAX_SECRET_BYTES = 64
const SIGNATURE_VERSION = "v1"
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/
const INVALID_SECRET_MESSAGE = "Invalid webhook signing secret"

function encodeBase64(bytes: Uint8Array): string {
  return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""))
}

function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(Array.from(atob(value), (character) => character.charCodeAt(0)))
}

function secretKeyBytes(secret: string): Uint8Array<ArrayBuffer> | null {
  if (!secret.startsWith(SECRET_PREFIX)) return null
  const encoded = secret.slice(SECRET_PREFIX.length)
  if (!BASE64_PATTERN.test(encoded)) return null
  const bytes = decodeBase64(encoded)
  return bytes.length >= MIN_SECRET_BYTES && bytes.length <= MAX_SECRET_BYTES ? bytes : null
}

export const StandardWebhookSecretSchema = z.string().refine((secret) => secretKeyBytes(secret) !== null, {
  message: INVALID_SECRET_MESSAGE,
})

export const StandardWebhookSigningInputSchema = z.strictObject({
  secret: StandardWebhookSecretSchema,
  id: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[A-Za-z0-9_-]+$/),
  timestampSeconds: z.number().int().nonnegative(),
  body: z.string(),
})

export type StandardWebhookSigningInput = z.infer<typeof StandardWebhookSigningInputSchema>

export type StandardWebhookHeaders = {
  readonly [STANDARD_WEBHOOK_HEADERS.id]: string
  readonly [STANDARD_WEBHOOK_HEADERS.timestamp]: string
  readonly [STANDARD_WEBHOOK_HEADERS.signature]: string
}

export function generateStandardWebhookSecret(): string {
  return `${SECRET_PREFIX}${encodeBase64(crypto.getRandomValues(new Uint8Array(GENERATED_SECRET_BYTES)))}`
}

export async function signStandardWebhook(input: StandardWebhookSigningInput): Promise<string> {
  const keyBytes = secretKeyBytes(input.secret)
  if (!keyBytes) throw new Error(INVALID_SECRET_MESSAGE)
  const parsed = StandardWebhookSigningInputSchema.parse(input)
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
  const content = new TextEncoder().encode(`${parsed.id}.${parsed.timestampSeconds}.${parsed.body}`)
  const mac = await crypto.subtle.sign("HMAC", key, content)
  return `${SIGNATURE_VERSION},${encodeBase64(new Uint8Array(mac))}`
}

export async function standardWebhookHeaders(input: StandardWebhookSigningInput): Promise<StandardWebhookHeaders> {
  const signature = await signStandardWebhook(input)
  return {
    [STANDARD_WEBHOOK_HEADERS.id]: input.id,
    [STANDARD_WEBHOOK_HEADERS.timestamp]: String(input.timestampSeconds),
    [STANDARD_WEBHOOK_HEADERS.signature]: signature,
  }
}
