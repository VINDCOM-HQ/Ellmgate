import z from "zod"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { UrlValidation } from "../security/url-validation"
import { ERROR_CODE_HEADER, readErrorResponse } from "../http/error-body"
import { HouseClient } from "../http/client-header"
import { REQUEST_ID_HEADER, uuidV7 } from "../http/request-id"

const BOOTSTRAP_PATH = "/api/v1/device/bootstrap"
const DEFAULT_TIMEOUT_MS = 15_000

export interface DeviceBootstrapOptions {
  readonly adminConsoleUrl: string
  readonly token: string
  readonly timeoutMs?: number
  readonly nonce?: string
}

export const DeviceBootstrapRefusalCode = z.enum([
  "unauthorized",
  "forbidden",
  "not_found",
  "invalid_request",
  "rate_limited",
  "internal_error",
  "service_unavailable",
  "upstream_failed",
  "upstream_timeout",
  "account_suspended",
  "license_required",
  "session_expired",
  "reauthentication_required",
  "enrolled_device_required",
  "device_proof_failed",
  "device_proof_unavailable",
  "mak_required",
])
export type DeviceBootstrapRefusalCode = z.infer<typeof DeviceBootstrapRefusalCode>

export type DeviceBootstrapOutcome =
  | { readonly kind: "ok"; readonly response: Response }
  | { readonly kind: "refused"; readonly status: number; readonly code: DeviceBootstrapRefusalCode | null }

export type DeviceBootstrapUnreachableReason = "network" | "timeout"

export class DeviceBootstrapUnreachableError extends Error {
  constructor(readonly reason: DeviceBootstrapUnreachableReason) {
    super(`Bootstrap failed: ${reason === "timeout" ? "timed out" : "network error"}`)
    this.name = "DeviceBootstrapUnreachableError"
  }
}

function closedCode(candidate: unknown): DeviceBootstrapRefusalCode | null {
  const parsed = DeviceBootstrapRefusalCode.safeParse(candidate)
  return parsed.success ? parsed.data : null
}

async function refusalOf(response: Response): Promise<DeviceBootstrapOutcome> {
  const envelope = await readErrorResponse(response)
  const code = closedCode(envelope?.error.code) ?? closedCode(response.headers.get(ERROR_CODE_HEADER)?.trim())
  return { kind: "refused", status: response.status, code }
}

function unreachableReason(error: unknown): DeviceBootstrapUnreachableReason {
  return error instanceof Error && error.name === "TimeoutError" ? "timeout" : "network"
}

export async function requestDeviceBootstrap(options: DeviceBootstrapOptions): Promise<DeviceBootstrapOutcome> {
  const url = UrlValidation.joinUrl(options.adminConsoleUrl.replace(/\/+$/, ""), BOOTSTRAP_PATH)
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${options.token}`,
      Accept: "application/json",
      [HouseClient.HEADER]: HouseClient.current("webui"),
      [REQUEST_ID_HEADER]: uuidV7(),
      ...(options.nonce ? { [ConfigSignature.NONCE_HEADER]: options.nonce } : {}),
    },
    signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
  }).catch((error: unknown) => {
    throw new DeviceBootstrapUnreachableError(unreachableReason(error))
  })
  if (response.ok) return { kind: "ok", response }
  return refusalOf(response)
}
