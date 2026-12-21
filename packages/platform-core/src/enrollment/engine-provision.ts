import z from "zod"
import { LicenseBlockedReason } from "@vindcom/platform-core/schemas/license-blocked-reason"
import {
  EngineRequestRefused,
  engineErrorOf,
  engineHttpRequest,
  parseEngineJson,
  type EngineEndpoint,
} from "@ellmgate-ai/sdk/engine-http"

export namespace EngineProvision {
  export const PATHS = {
    applyProvisioning: "/api/v1/provisioning/applications",
    refreshProvisioning: "/api/v1/provisioning/refreshes",
  } as const
  export type OperationId = keyof typeof PATHS

  export const Result = z.strictObject({
    licenseBlockedReason: LicenseBlockedReason.Schema.nullable(),
    approvedModelCount: z.number().int().nonnegative(),
    enabledProviderCount: z.number().int().nonnegative(),
    cached: z.boolean(),
  })
  export type Result = z.infer<typeof Result>

  const Reply = z.strictObject({ data: Result })

  export const BlockReason = z.enum([
    ...LicenseBlockedReason.Schema.options,
    "no_models",
    "revoked",
    "unreachable",
    "unauthenticated",
    "enrolled_device_required",
    "update_required",
    "other_deployment",
    "device_not_recognised",
    "config_unverified",
    "generic",
  ])
  export type BlockReason = z.infer<typeof BlockReason>

  export type Verdict =
    | { readonly kind: "ready"; readonly cached: boolean }
    | { readonly kind: "blocked"; readonly reason: BlockReason; readonly consoleHost?: string }

  export type Answer = { readonly status: number; readonly body: unknown }

  export const FailureKind = z.enum([
    "bad_request",
    "guard_refused",
    "transport_refused",
    "timeout",
    "aborted",
    "unreadable_reply",
    "bad_reply",
    "unexpected_status",
  ])
  export type FailureKind = z.infer<typeof FailureKind>

  export type Failure = {
    readonly kind: FailureKind
    readonly errorName: string | null
    readonly status: number | null
    readonly code: string | null
  }

  export type Attempt = { readonly answer: Answer | null; readonly failure: Failure | null }

  export type Fetcher = (
    url: string,
    init: {
      readonly method: string
      readonly headers: Readonly<Record<string, string>>
      readonly body?: string
      readonly signal: AbortSignal
    },
  ) => Promise<{ readonly status: number; readonly text: () => Promise<string> }>

  export type Endpoint = EngineEndpoint

  const REFUSAL_REASONS: Readonly<Record<string, BlockReason>> = {
    unauthorized: "unauthenticated",
    not_signed_in: "unauthenticated",
    session_expired: "unauthenticated",
    console_unavailable: "unreachable",
    enrollment_revoked: "revoked",
    enrolled_device_required: "enrolled_device_required",
    client_api_unsupported: "update_required",
    engine_update_required: "update_required",
    deployment_mismatch: "other_deployment",
    device_not_recognised: "device_not_recognised",
    config_unverified: "config_unverified",
  }

  const ConsoleHost = z
    .string()
    .min(1)
    .max(255)
    .regex(/^[A-Za-z0-9.:[\]-]+$/)

  export function consoleHostOf(details: Readonly<Record<string, unknown>> | undefined): string | undefined {
    const parsed = ConsoleHost.safeParse(details?.consoleHost)
    return parsed.success ? parsed.data : undefined
  }

  const TIMEOUT_MS = 30_000
  const SAFE_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/
  const SAFE_CODE = /^[a-z][a-z0-9_]{0,63}$/

  function errorNameOf(thrown: unknown): string {
    if (!(thrown instanceof Error)) return typeof thrown
    return SAFE_NAME.test(thrown.name) ? thrown.name : "Error"
  }

  function thrownKind(thrown: unknown): FailureKind {
    if (thrown instanceof EngineRequestRefused) return "guard_refused"
    const name = thrown instanceof Error ? thrown.name : null
    if (name === "TimeoutError") return "timeout"
    if (name === "AbortError") return "aborted"
    return "transport_refused"
  }

  function thrownFailure(kind: FailureKind, thrown: unknown): Failure {
    return { kind, errorName: errorNameOf(thrown), status: null, code: null }
  }

  export function failureOfAnswer(answer: Answer): Failure | null {
    if (answer.status === 200) {
      return Reply.safeParse(answer.body).success
        ? null
        : { kind: "bad_reply", errorName: null, status: 200, code: null }
    }
    const refusal = engineErrorOf(answer.status, answer.body)
    if (refusal && REFUSAL_REASONS[refusal.code]) return null
    const code = refusal && SAFE_CODE.test(refusal.code) ? refusal.code : null
    return { kind: "unexpected_status", errorName: null, status: answer.status, code }
  }

  export function failureCode(failure: Failure): string {
    if (failure.kind !== "unexpected_status") return failure.kind
    return failure.code ? `unexpected_status:${failure.status}:${failure.code}` : `unexpected_status:${failure.status}`
  }

  export function describeFailure(failure: Failure): string {
    return failure.errorName ? `${failureCode(failure)} (${failure.errorName})` : failureCode(failure)
  }

  export function verdictOf(result: Result): Verdict {
    if (result.cached) return { kind: "ready", cached: true }
    if (result.licenseBlockedReason) return { kind: "blocked", reason: result.licenseBlockedReason }
    if (result.approvedModelCount === 0) return { kind: "blocked", reason: "no_models" }
    return { kind: "ready", cached: false }
  }

  export function verdict(answer: Answer | null): Verdict {
    if (!answer) return { kind: "blocked", reason: "generic" }
    if (answer.status !== 200) {
      const refusal = engineErrorOf(answer.status, answer.body)
      const reason = (refusal && REFUSAL_REASONS[refusal.code]) || "generic"
      const consoleHost = consoleHostOf(refusal?.details)
      return consoleHost ? { kind: "blocked", reason, consoleHost } : { kind: "blocked", reason }
    }
    const parsed = Reply.safeParse(answer.body)
    return parsed.success ? verdictOf(parsed.data.data) : { kind: "blocked", reason: "generic" }
  }

  export function httpRequest(endpoint: Endpoint, operationId: OperationId = "applyProvisioning") {
    return engineHttpRequest(endpoint, { method: "POST", path: PATHS[operationId] })
  }

  function planned(endpoint: Endpoint, operationId: OperationId) {
    try {
      return { request: httpRequest(endpoint, operationId), failure: null }
    } catch (thrown) {
      return { request: null, failure: thrownFailure("bad_request", thrown) }
    }
  }

  async function replyText(response: { readonly text: () => Promise<string> }) {
    try {
      return { text: await response.text(), failure: null }
    } catch (thrown) {
      return { text: null, failure: thrownFailure("unreadable_reply", thrown) }
    }
  }

  export async function attempt(
    fetcher: Fetcher,
    endpoint: Endpoint,
    operationId: OperationId = "applyProvisioning",
  ): Promise<Attempt> {
    const plan = planned(endpoint, operationId)
    if (!plan.request) return { answer: null, failure: plan.failure }
    const outgoing = plan.request
    const sent = await Promise.resolve()
      .then(() =>
        fetcher(outgoing.url, {
          method: outgoing.method,
          headers: outgoing.headers,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        }),
      )
      .then(
        (response) => ({ response, failure: null }),
        (thrown: unknown) => ({ response: null, failure: thrownFailure(thrownKind(thrown), thrown) }),
      )
    if (!sent.response) return { answer: null, failure: sent.failure }
    const read = await replyText(sent.response)
    if (read.text === null) return { answer: null, failure: read.failure }
    const answer = { status: sent.response.status, body: parseEngineJson(read.text) }
    return { answer, failure: failureOfAnswer(answer) }
  }

  export async function request(
    fetcher: Fetcher,
    endpoint: Endpoint,
    operationId: OperationId = "applyProvisioning",
  ): Promise<Answer | null> {
    return (await attempt(fetcher, endpoint, operationId)).answer
  }

  export const MESSAGES: Readonly<Record<BlockReason, string>> = {
    license_not_activated:
      "This deployment is not activated. An administrator must activate a licence in the Admin Console.",
    license_expired: "This deployment's licence has expired. An administrator must renew it in the Admin Console.",
    license_suspended: "This deployment's licence is suspended. Contact your administrator.",
    license_revoked: "This deployment's licence was revoked. Contact your administrator.",
    no_models:
      "No AI providers or models are configured. An administrator must configure at least one model in the Admin Console.",
    revoked: "Your organisation revoked this device's enrolment. Ask IT for a new enrolment link, then enrol again.",
    unreachable:
      "The admin console could not be reached and no cached configuration exists on this device. Check the network and try again.",
    unauthenticated: "Sign-in was not accepted by the Ellmgate engine. Sign in again.",
    enrolled_device_required: "This organisation requires an enrolled device. Ask IT to enrol this device.",
    update_required: "This Ellmgate app and the Ellmgate engine on this device do not match. Update Ellmgate.",
    other_deployment:
      "This device is enrolled with a different Ellmgate deployment. Ask your IT administrator to re-enrol it for this organisation.",
    device_not_recognised:
      "Your organisation's admin console does not recognise this device's enrolment. The device may have been unenrolled, or the console was replaced by a different deployment. Ask your IT administrator to re-enrol it for this organisation.",
    config_unverified:
      "This device could not verify your organisation's configuration. If the admin console was replaced or reinstalled, this device is still enrolled with the old one. Ask your IT administrator to re-enrol it for this organisation.",
    generic: "Ellmgate could not apply your organisation's configuration. Try again, and contact IT if it persists.",
  }

  const HOST_MESSAGES: Readonly<Partial<Record<BlockReason, (host: string) => string>>> = {
    other_deployment: (host) =>
      `This device is enrolled with a different Ellmgate deployment (${host}). Ask your IT administrator to re-enrol it for this organisation.`,
    device_not_recognised: (host) =>
      `The admin console at ${host} does not recognise this device's enrolment. The device may have been unenrolled, or the console was replaced by a different deployment. Ask your IT administrator to re-enrol it for this organisation.`,
    config_unverified: (host) =>
      `This device could not verify your organisation's configuration from ${host}. If that admin console was replaced or reinstalled, this device is still enrolled with the old one. Ask your IT administrator to re-enrol it for this organisation.`,
    revoked: (host) =>
      `Your organisation revoked this device's enrolment with ${host}. Ask IT for a new enrolment link, then enrol again.`,
  }

  export function messageFor(reason: BlockReason, consoleHost?: string): string {
    const withHost = consoleHost ? HOST_MESSAGES[reason] : undefined
    return withHost && consoleHost ? withHost(consoleHost) : MESSAGES[reason]
  }
}
