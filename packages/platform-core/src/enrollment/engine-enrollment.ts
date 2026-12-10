import z from "zod"
import { ConsoleUrl } from "@vindcom/platform-core/enrollment/console-url"
import {
  MAX_REPLY_BYTES as ENGINE_MAX_REPLY_BYTES,
  engineErrorOf,
  engineHttpRequest,
  parseEngineJson,
  type EngineEndpoint,
  type EngineHttpRequest,
} from "@ellmgate-ai/sdk/engine-http"
import type { EnrollmentTarget } from "@vindcom/platform-core/enrollment/enrollment-target"
import { EnrollmentLifecycle } from "@vindcom/platform-core/schemas/enrollment-lifecycle"

export namespace EngineEnrollment {
  export const PATH = "/api/v1/device-enrollment"
  export const AUTHORIZATIONS_PATH = `${PATH}/authorizations`
  export const CREDENTIAL_PATH = `${PATH}/credential`
  export const MAX_REPLY_BYTES = ENGINE_MAX_REPLY_BYTES

  export const ErrorCode = z.enum([
    "invalid_request",
    "invalid_token",
    "insecure_console",
    "console_mismatch",
    "console_misconfigured",
    "user_enrollment_disabled",
    "unenroll_forbidden",
    "elevation_required",
    "no_pending_enrollment",
    "fingerprint_mismatch",
    "enrollment_refused",
    "enrollment_unverified",
    "policy_mismatch",
    "console_unavailable",
    "storage_unavailable",
    "internal_error",
    "local_transport_required",
    "origin_forbidden",
    "unsupported_media_type",
    "payload_too_large",
    "unauthorized",
    "client_api_unsupported",
    "engine_update_required",
  ])
  export type ErrorCode = z.infer<typeof ErrorCode>

  export const ClientErrorCode = z.enum(["engine_unreachable", "unexpected_reply", "declined"])
  export type ClientErrorCode = z.infer<typeof ClientErrorCode>

  export type Code = ErrorCode | ClientErrorCode

  const FlowId = z
    .string()
    .min(1)
    .max(128)
    .regex(/^[A-Za-z0-9_-]+$/)
  const Fingerprint = EnrollmentLifecycle.DeploymentFingerprint

  export const Status = z.strictObject({
    state: EnrollmentLifecycle.State,
    consoleHost: EnrollmentLifecycle.ConsoleHost.optional(),
    consoleUrl: ConsoleUrl.Canonical.optional(),
    deploymentFingerprint: Fingerprint.optional(),
    enrollmentId: EnrollmentLifecycle.Uuid.optional(),
    enrolledAt: EnrollmentLifecycle.Rfc3339.optional(),
    source: EnrollmentLifecycle.Source.optional(),
    kid: z.string().min(1).max(128).optional(),
    recoveryKid: z.string().min(1).max(128).optional(),
    userKey: EnrollmentLifecycle.UserKeyStatus.optional(),
  })
  export type Status = z.infer<typeof Status>

  export const Prepared = z.strictObject({
    flowId: FlowId,
    expiresInSeconds: z.number().int().nonnegative(),
    enrollment: Status,
  })
  export type Prepared = z.infer<typeof Prepared>

  export const Confirmed = z.strictObject({ enrollment: Status, restartRequired: z.boolean() })
  export type Confirmed = z.infer<typeof Confirmed>

  export const Unenrolled = z.strictObject({ enrollment: Status, consoleNotified: z.boolean() })
  export type Unenrolled = z.infer<typeof Unenrolled>

  export const Scope = z.enum(["user", "machine"])
  export type Scope = z.infer<typeof Scope>

  export const StartRequest = z.union([
    z.strictObject({ link: z.string().min(1).max(4096) }),
    z.strictObject({ consoleUrl: z.string().min(1).max(2048), token: z.string().min(1).max(256) }),
  ])
  export type StartRequest = z.infer<typeof StartRequest>

  export const CompletionRequest = z.strictObject({ deploymentFingerprint: Fingerprint })
  export type CompletionRequest = z.infer<typeof CompletionRequest>

  export type Request =
    | { readonly operationId: "getDeviceEnrollment"; readonly method: "GET"; readonly path: string }
    | {
        readonly operationId: "startDeviceEnrollment"
        readonly method: "POST"
        readonly path: string
        readonly body: StartRequest
      }
    | {
        readonly operationId: "completeDeviceEnrollment"
        readonly method: "POST"
        readonly path: string
        readonly body: CompletionRequest
      }
    | { readonly operationId: "cancelDeviceEnrollment"; readonly method: "DELETE"; readonly path: string }
    | {
        readonly operationId: "removeDeviceEnrollment"
        readonly method: "DELETE"
        readonly path: string
        readonly query: { readonly scope: Scope }
      }

  export function flowPath(flowId: string): string {
    return `${AUTHORIZATIONS_PATH}/${encodeURIComponent(flowId)}`
  }

  export const Refusal = z.strictObject({
    status: z.number().int().min(400).max(599),
    code: z.string().min(1).max(64),
    retryAfterSeconds: z.number().int().nonnegative().optional(),
  })
  export type Refusal = z.infer<typeof Refusal>

  export const Reply = z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("status"), enrollment: Status }),
    z.strictObject({ kind: z.literal("prepared"), prepared: Prepared }),
    z.strictObject({ kind: z.literal("confirmed"), confirmed: Confirmed }),
    z.strictObject({ kind: z.literal("cancelled") }),
    z.strictObject({ kind: z.literal("unenrolled"), unenrolled: Unenrolled }),
    z.strictObject({ kind: z.literal("refused"), refusal: Refusal }),
    z.strictObject({ kind: z.literal("declined") }),
    z.strictObject({ kind: z.literal("unexpected") }),
  ])
  export type Reply = z.infer<typeof Reply>

  export type Transport = (request: Request) => Promise<unknown>

  export type Failure = { readonly ok: false; readonly code: Code; readonly retryAfter?: number }
  export type Result<T> = { readonly ok: true; readonly value: T } | Failure

  const DataEnvelope = z.strictObject({ data: z.unknown() })

  const UNEXPECTED: Reply = { kind: "unexpected" }

  function dataOf(body: unknown): unknown {
    const envelope = DataEnvelope.safeParse(body)
    return envelope.success ? envelope.data.data : undefined
  }

  function successOf(request: Request, status: number, body: unknown): unknown {
    if (request.operationId === "cancelDeviceEnrollment") return status === 204 ? { kind: "cancelled" } : UNEXPECTED
    if (request.operationId === "startDeviceEnrollment")
      return status === 201 ? { kind: "prepared", prepared: dataOf(body) } : UNEXPECTED
    if (status !== 200) return UNEXPECTED
    if (request.operationId === "getDeviceEnrollment") return { kind: "status", enrollment: dataOf(body) }
    if (request.operationId === "completeDeviceEnrollment") return { kind: "confirmed", confirmed: dataOf(body) }
    return { kind: "unenrolled", unenrolled: dataOf(body) }
  }

  export function replyFromHttp(request: Request, answer: { readonly status: number; readonly body: string }): unknown {
    const body = parseEngineJson(answer.body)
    if (answer.status >= 200 && answer.status < 300) return successOf(request, answer.status, body)
    const refusal = engineErrorOf(answer.status, body)
    if (!refusal) return UNEXPECTED
    const retry = refusal.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: refusal.retryAfterSeconds }
    return { kind: "refused", refusal: { status: answer.status, code: refusal.code, ...retry } }
  }

  function refused(refusal: Refusal): Failure {
    const code = ErrorCode.safeParse(refusal.code)
    if (!code.success) return { ok: false, code: "unexpected_reply" }
    const retryAfter = refusal.retryAfterSeconds
    return retryAfter === undefined ? { ok: false, code: code.data } : { ok: false, code: code.data, retryAfter }
  }

  export function interpret<T>(raw: unknown, pick: (reply: Reply) => T | undefined): Result<T> {
    const parsed = Reply.safeParse(raw)
    if (!parsed.success) return { ok: false, code: "unexpected_reply" }
    const reply = parsed.data
    if (reply.kind === "declined") return { ok: false, code: "declined" }
    if (reply.kind === "unexpected") return { ok: false, code: "unexpected_reply" }
    if (reply.kind === "refused") return refused(reply.refusal)
    const value = pick(reply)
    return value === undefined ? { ok: false, code: "unexpected_reply" } : { ok: true, value }
  }

  export function httpRequest(endpoint: EngineEndpoint, request: Request): EngineHttpRequest {
    if (request.method === "GET") return engineHttpRequest(endpoint, { method: "GET", path: request.path })
    if (request.operationId === "removeDeviceEnrollment")
      return engineHttpRequest(endpoint, { method: "DELETE", path: request.path, query: request.query })
    if (request.method === "DELETE") return engineHttpRequest(endpoint, { method: "DELETE", path: request.path })
    return engineHttpRequest(endpoint, { method: "POST", path: request.path, body: request.body })
  }

  export type HttpSend = (request: EngineHttpRequest) => Promise<{ readonly status: number; readonly body: string }>

  export function httpTransport(endpoint: () => Promise<EngineEndpoint>, sendHttp: HttpSend): Transport {
    return async (request) => replyFromHttp(request, await sendHttp(httpRequest(await endpoint(), request)))
  }

  const UNREACHABLE = Symbol("unreachable")

  async function send<T>(
    transport: Transport,
    request: Request,
    pick: (reply: Reply) => T | undefined,
  ): Promise<Result<T>> {
    const raw = await transport(request).catch(() => UNREACHABLE)
    if (raw === UNREACHABLE) return { ok: false, code: "engine_unreachable" }
    return interpret(raw, pick)
  }

  const pickStatus = (reply: Reply) => (reply.kind === "status" ? reply.enrollment : undefined)
  const pickPrepared = (reply: Reply) => (reply.kind === "prepared" ? reply.prepared : undefined)
  const pickConfirmed = (reply: Reply) => (reply.kind === "confirmed" ? reply.confirmed : undefined)
  const pickCancelled = (reply: Reply) => (reply.kind === "cancelled" ? null : undefined)
  const pickUnenrolled = (reply: Reply) => (reply.kind === "unenrolled" ? reply.unenrolled : undefined)

  function startRequest(target: EnrollmentTarget.Target): StartRequest {
    return target.kind === "link" ? { link: target.link } : { consoleUrl: target.consoleUrl, token: target.token }
  }

  async function prepare(transport: Transport, target: EnrollmentTarget.Target): Promise<Result<Prepared>> {
    const body = StartRequest.safeParse(startRequest(target))
    if (!body.success) return { ok: false, code: "invalid_request" }
    return send(
      transport,
      { operationId: "startDeviceEnrollment", method: "POST", path: AUTHORIZATIONS_PATH, body: body.data },
      pickPrepared,
    )
  }

  async function confirm(
    transport: Transport,
    flowId: string,
    deploymentFingerprint: string,
  ): Promise<Result<Confirmed>> {
    const id = FlowId.safeParse(flowId)
    const body = CompletionRequest.safeParse({ deploymentFingerprint })
    if (!id.success || !body.success) return { ok: false, code: "invalid_request" }
    return send(
      transport,
      {
        operationId: "completeDeviceEnrollment",
        method: "POST",
        path: `${flowPath(id.data)}/completion`,
        body: body.data,
      },
      pickConfirmed,
    )
  }

  async function cancel(transport: Transport, flowId: string): Promise<Result<null>> {
    const id = FlowId.safeParse(flowId)
    if (!id.success) return { ok: false, code: "invalid_request" }
    return send(
      transport,
      { operationId: "cancelDeviceEnrollment", method: "DELETE", path: flowPath(id.data) },
      pickCancelled,
    )
  }

  export type Client = {
    readonly status: () => Promise<Result<Status>>
    readonly prepare: (target: EnrollmentTarget.Target) => Promise<Result<Prepared>>
    readonly confirm: (flowId: string, deploymentFingerprint: string) => Promise<Result<Confirmed>>
    readonly cancel: (flowId: string) => Promise<Result<null>>
    readonly unenroll: (scope: Scope) => Promise<Result<Unenrolled>>
  }

  export function client(transport: Transport): Client {
    return {
      status: () => send(transport, { operationId: "getDeviceEnrollment", method: "GET", path: PATH }, pickStatus),
      prepare: (target) => prepare(transport, target),
      confirm: (flowId, deploymentFingerprint) => confirm(transport, flowId, deploymentFingerprint),
      cancel: (flowId) => cancel(transport, flowId),
      unenroll: (scope) =>
        send(
          transport,
          { operationId: "removeDeviceEnrollment", method: "DELETE", path: CREDENTIAL_PATH, query: { scope } },
          pickUnenrolled,
        ),
    }
  }

  export const MESSAGES: Readonly<Record<Code, string>> = {
    invalid_request: "The enrolment request is not valid.",
    invalid_token: "The enrolment token or link is not valid. Ask IT for a new one.",
    insecure_console: "The admin console address must use HTTPS.",
    console_mismatch: "This device is managed by a different admin console.",
    console_misconfigured: "The admin console configured on this device is not valid. Ask IT.",
    user_enrollment_disabled: "Your organisation does not allow users to enrol this device.",
    unenroll_forbidden: "Unenrolling this device needs administrator rights. Ask your IT administrator.",
    elevation_required: "Enrolment needs administrator rights. Ask your IT administrator to enrol this device.",
    no_pending_enrollment: "The enrolment expired or was replaced. Start again.",
    fingerprint_mismatch: "The deployment fingerprint did not match. Nothing was saved.",
    enrollment_refused: "The admin console refused the enrolment token. Ask IT for a new one.",
    enrollment_unverified: "The admin console response could not be verified. Nothing was saved.",
    policy_mismatch: "The admin console does not match this device's enrolment policy.",
    console_unavailable: "The admin console could not be reached or is busy. Try again later.",
    storage_unavailable: "Protected local storage is unavailable.",
    internal_error: "The enrolment could not be completed.",
    local_transport_required: "The Ellmgate engine refused the request because the connection is not trusted.",
    origin_forbidden: "The Ellmgate engine refused the request because the connection is not trusted.",
    unsupported_media_type: "The enrolment request is not valid.",
    payload_too_large: "The enrolment request is too large.",
    unauthorized: "The Ellmgate engine did not accept this connection. Restart Ellmgate and try again.",
    client_api_unsupported: "This version of Ellmgate is too old for the engine on this device. Update Ellmgate.",
    engine_update_required: "The Ellmgate engine on this device is too old. Update Ellmgate on this device.",
    engine_unreachable: "The Ellmgate engine is not running. Restart Ellmgate and try again.",
    unexpected_reply: "The Ellmgate engine gave an unexpected answer. Update Ellmgate and try again.",
    declined: "Enrolment cancelled. Nothing was saved.",
  }

  export function messageFor(code: Code): string {
    return MESSAGES[code]
  }
}
