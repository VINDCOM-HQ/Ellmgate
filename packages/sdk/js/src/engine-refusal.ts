import { z } from "zod"
import { ENGINE_API_REVISION, ENGINE_API_VERSION, ENGINE_ERROR_STATUSES } from "./generated/contract.gen.js"
import type { EngineErrorCode } from "./generated/contract.gen.js"
import type { EngineApi } from "./generated/sdk.gen.js"
import type { EngineVersionInfo } from "./generated/types.gen.js"
import { EngineErrorResponse } from "./engine-http.js"
import { HANDSHAKE_REFUSAL_STATUS, isHandshakeCode, type HandshakeCode } from "./handshake.js"
import { plainRefusalText, policyRefusalText } from "./refusal-text.js"

export const UPDATE_ELLMGATE_TEXT = "Update Ellmgate on this device"
export const UPDATE_EXTENSION_TEXT = "Update the Ellmgate extension"
export const UNEXPECTED_REPLY_TEXT = "The Ellmgate engine sent a reply this app does not understand"

export type EngineRefusalCode = EngineErrorCode | "unexpected_reply"

export type EngineRefusal = {
  readonly code: EngineRefusalCode
  readonly status: number
  readonly message: string
  readonly updateRequired: boolean
  readonly retryAfterSeconds?: number
  readonly details?: Readonly<Record<string, unknown>>
}

export type EngineCompatibility =
  | { readonly compatible: true; readonly version: EngineVersionInfo }
  | { readonly compatible: false; readonly refusal: EngineRefusal }

const VersionInfo = z.object({
  product: z.literal("ellmgate"),
  version: z.string().min(1),
  edition: z.enum(["community", "enterprise"]),
  build: z.object({
    channel: z.enum(["stable", "beta", "dev"]),
    commit: z.string().optional(),
    date: z.string().optional(),
  }),
  api: z.object({ version: z.number().int(), revision: z.number().int() }),
  clientApi: z.object({ min: z.number().int(), max: z.number().int() }),
})

const VersionReply = z.object({ data: VersionInfo })

const FIXED_TEXT: Readonly<Record<HandshakeCode, string>> = {
  client_api_unsupported: UPDATE_EXTENSION_TEXT,
  engine_update_required: UPDATE_ELLMGATE_TEXT,
}

function isKnownCode(code: string): code is EngineErrorCode {
  return Object.hasOwn(ENGINE_ERROR_STATUSES, code)
}

function unexpected(status: number): EngineRefusal {
  return { code: "unexpected_reply", status, message: UNEXPECTED_REPLY_TEXT, updateRequired: false }
}

function updateRequired(code: HandshakeCode, status = HANDSHAKE_REFUSAL_STATUS): EngineRefusal {
  return { code, status, message: FIXED_TEXT[code], updateRequired: true }
}

export function engineRefusalOf(body: unknown, status?: number): EngineRefusal {
  const parsed = EngineErrorResponse.safeParse(body)
  const observed = status ?? (parsed.success ? parsed.data.error.status : 0)
  if (!parsed.success || parsed.data.error.status !== observed) return unexpected(observed)
  const { code, message, retryAfterSeconds, details } = parsed.data.error
  if (!isKnownCode(code)) return unexpected(observed)
  if (isHandshakeCode(code)) return updateRequired(code, observed)
  return {
    code,
    status: observed,
    message,
    updateRequired: false,
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
    ...(details === undefined ? {} : { details }),
  }
}

export function renderEngineRefusal(refusal: EngineRefusal): string {
  if (isHandshakeCode(refusal.code)) return FIXED_TEXT[refusal.code]
  return plainRefusalText(refusal.message) ?? policyRefusalText(refusal.code) ?? UNEXPECTED_REPLY_TEXT
}

export function compatibilityOf(status: number, body: unknown): EngineCompatibility {
  if (status === 404) return { compatible: false, refusal: updateRequired("engine_update_required", 404) }
  if (status >= 400) return { compatible: false, refusal: engineRefusalOf(body, status) }
  const parsed = VersionReply.safeParse(body)
  if (!parsed.success) return { compatible: false, refusal: unexpected(status) }
  const { api, ...rest } = parsed.data.data
  if (api.version !== ENGINE_API_VERSION || api.revision < ENGINE_API_REVISION) {
    return { compatible: false, refusal: updateRequired("engine_update_required", status) }
  }
  const version: EngineVersionInfo = { ...rest, api: { version: ENGINE_API_VERSION, revision: api.revision } }
  return { compatible: true, version }
}

export async function checkEngineCompatibility(api: EngineApi): Promise<EngineCompatibility> {
  const result = await api.getSystemVersion({ throwOnError: false })
  const status = result.response?.status ?? 0
  return compatibilityOf(status, result.error ?? result.data)
}
