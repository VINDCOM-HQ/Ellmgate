import type { GatewayChatDelta } from "@/api/gateway-client"
import { MODEL_IMAGE_INPUT_NOTICE, MODEL_PDF_INPUT_NOTICE } from "./model-attachment-support"
import type { ClientEvents } from "./client-events"
import { recordClientEvent } from "./client-event-reporter"

export const PROVIDER_REQUEST_REJECTED_MESSAGE =
  "The model provider rejected this request. If it includes an attachment, the model may not accept that file type."

export const ATTACHMENT_REFUSED_MESSAGE =
  "An attachment was not accepted. Remove it or choose a different model, then try again."

export const REQUEST_ID_HEADER = "x-request-id"

type RefusalCopy = { readonly message: string; readonly referenced: boolean }

const REFUSALS: ReadonlyMap<string, RefusalCopy> = new Map([
  ["model_image_input_unsupported", { message: MODEL_IMAGE_INPUT_NOTICE, referenced: false }],
  ["model_pdf_input_unsupported", { message: MODEL_PDF_INPUT_NOTICE, referenced: false }],
  ["provider_request_rejected", { message: PROVIDER_REQUEST_REJECTED_MESSAGE, referenced: true }],
])

const TURN_REFUSALS: ReadonlyMap<string, RefusalCopy> = new Map([
  ["provider_rejected", { message: PROVIDER_REQUEST_REJECTED_MESSAGE, referenced: true }],
  ["attachment_refused", { message: ATTACHMENT_REFUSED_MESSAGE, referenced: false }],
])

const REQUEST_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function withSupportReference(message: string, requestId: string | null | undefined): string {
  const id = requestId?.trim() ?? ""
  return REQUEST_ID_PATTERN.test(id) ? `${message} Reference: ${id}` : message
}

function copyText(copy: RefusalCopy, requestId: string | null | undefined): string {
  return copy.referenced ? withSupportReference(copy.message, requestId) : copy.message
}

export class GatewayRefusalError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly requestId: string | null,
  ) {
    super(message)
    this.name = "GatewayRefusalError"
  }
}

export function providerRefusalEvent(
  code: string | null | undefined,
  requestId: string | null | undefined,
): ClientEvents.Report | null {
  if (!code || !(REFUSALS.has(code) || TURN_REFUSALS.has(code))) return null
  return { code: "provider_refused", errorCode: code, requestId: requestId ?? null }
}

function recordRefusal(code: string, requestId: string | null | undefined): void {
  const report = providerRefusalEvent(code, requestId)
  if (report) recordClientEvent(report)
}

export function refusalForCode(
  code: string | null | undefined,
  requestId: string | null | undefined,
): GatewayRefusalError | null {
  const copy = code ? REFUSALS.get(code) : undefined
  if (!code || !copy) return null
  recordRefusal(code, requestId)
  return new GatewayRefusalError(code, copyText(copy, requestId), requestId ?? null)
}

export function turnRefusalMessage(code: string | undefined): string | null {
  const copy = code ? TURN_REFUSALS.get(code) : undefined
  return copy?.message ?? null
}

export function referencedFailureDelta(
  delta: GatewayChatDelta,
  requestId: string | null | undefined,
): GatewayChatDelta {
  if (delta.type !== "error" || !delta.code) return delta
  const copy = TURN_REFUSALS.get(delta.code)
  if (!copy) return delta
  recordRefusal(delta.code, requestId)
  return { ...delta, message: copyText(copy, requestId) }
}
