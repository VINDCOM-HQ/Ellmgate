import { z } from "zod"
import { License } from "@vindcom/platform-core/schemas/license"
import { HEARTBEAT_HMAC_HEADER, signHeartbeatPayload } from "@vindcom/platform-core/security/heartbeat-integrity"
import { cappedRetryAfterMs } from "@vindcom/platform-core/api/retry-policy"
import {
  activationErrorCode,
  fetchActivationServer,
  readActivationErrorMessage,
  type ActivationErrorCode,
} from "#lib/server/activation-http.ts"
import {
  hasActivationServerErrorCode,
  readActivationServerErrorCode,
  type ActivationServerErrorCode,
} from "#lib/server/activation-error-codes.ts"

const HEARTBEAT_PATH = "/api/v1/license/heartbeat"

const NO_ACTIVE_LICENSE_ERROR = "No active license"
const HMAC_FAILURE_PREFIX = "HMAC signature"

export type HeartbeatPayload = License.HeartbeatRequest

export type HeartbeatRefusal = "hmac_signature" | "no_active_license" | "other"

export type HeartbeatDelivery =
  | { kind: "accepted"; data: License.HeartbeatResponse }
  | { kind: "malformed"; status: number }
  | { kind: "network" }
  | {
      kind: "rejected"
      status: number
      code: ActivationErrorCode
      refusal: HeartbeatRefusal
      data: License.HeartbeatResponse | null
      retryAfterMs: number | null
    }

const HeartbeatEnvelopeSchema = z.object({ data: License.HeartbeatResponseSchema })

async function readJson(response: Response): Promise<unknown> {
  return response.json().catch(() => null)
}

const REFUSAL_BY_CODE: Readonly<Partial<Record<ActivationServerErrorCode, HeartbeatRefusal>>> = {
  heartbeat_signature_required: "hmac_signature",
  heartbeat_signature_invalid: "hmac_signature",
  no_active_license: "no_active_license",
}

function heartbeatRefusal(upstreamCode: ActivationServerErrorCode | null, message: string | null): HeartbeatRefusal {
  if (upstreamCode !== null) return REFUSAL_BY_CODE[upstreamCode] ?? "other"
  return heartbeatRefusalByText(message)
}

function heartbeatRefusalByText(message: string | null): HeartbeatRefusal {
  if (message === NO_ACTIVE_LICENSE_ERROR) return "no_active_license"
  if (message?.startsWith(HMAC_FAILURE_PREFIX)) return "hmac_signature"
  return "other"
}

async function interpretResponse(response: Response): Promise<HeartbeatDelivery> {
  const body = await readJson(response)
  if (response.ok) {
    const parsed = HeartbeatEnvelopeSchema.safeParse(body)
    return parsed.success
      ? { kind: "accepted", data: parsed.data.data }
      : { kind: "malformed", status: response.status }
  }
  const withData = HeartbeatEnvelopeSchema.safeParse(body)
  const upstreamCode = readActivationServerErrorCode(response.headers)
  return {
    kind: "rejected",
    status: response.status,
    code: activationErrorCode(response.status, upstreamCode, hasActivationServerErrorCode(response.headers)),
    refusal: heartbeatRefusal(upstreamCode, readActivationErrorMessage(body)),
    data: withData.success ? withData.data.data : null,
    retryAfterMs: cappedRetryAfterMs(response.headers.get("retry-after"), Date.now()),
  }
}

export async function postActivationHeartbeat(params: {
  activationServerUrl: string
  tenantApiKey: string
  payload: HeartbeatPayload
}): Promise<HeartbeatDelivery> {
  const body = JSON.stringify(params.payload)
  const signature = await signHeartbeatPayload(body, params.tenantApiKey, params.payload.tenantId)
  let response: Response
  try {
    response = await fetchActivationServer(params.activationServerUrl, HEARTBEAT_PATH, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: `Bearer ${params.tenantApiKey}`,
        [HEARTBEAT_HMAC_HEADER]: signature,
      },
      body,
    })
  } catch {
    return { kind: "network" }
  }
  return interpretResponse(response)
}
