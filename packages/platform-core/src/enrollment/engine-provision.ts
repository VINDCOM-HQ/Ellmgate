import z from "zod"
import { LicenseBlockedReason } from "@vindcom/platform-core/schemas/license-blocked-reason"
import { engineErrorOf, engineHttpRequest, parseEngineJson, type EngineEndpoint } from "@ellmgate-ai/sdk/engine-http"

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
    "generic",
  ])
  export type BlockReason = z.infer<typeof BlockReason>

  export type Verdict =
    | { readonly kind: "ready"; readonly cached: boolean }
    | { readonly kind: "blocked"; readonly reason: BlockReason }

  export type Answer = { readonly status: number; readonly body: unknown }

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
  }

  const TIMEOUT_MS = 30_000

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
      return { kind: "blocked", reason: (refusal && REFUSAL_REASONS[refusal.code]) || "generic" }
    }
    const parsed = Reply.safeParse(answer.body)
    return parsed.success ? verdictOf(parsed.data.data) : { kind: "blocked", reason: "generic" }
  }

  export function httpRequest(endpoint: Endpoint, operationId: OperationId = "applyProvisioning") {
    return engineHttpRequest(endpoint, { method: "POST", path: PATHS[operationId] })
  }

  export async function request(
    fetcher: Fetcher,
    endpoint: Endpoint,
    operationId: OperationId = "applyProvisioning",
  ): Promise<Answer | null> {
    try {
      const planned = httpRequest(endpoint, operationId)
      const response = await fetcher(planned.url, {
        method: planned.method,
        headers: planned.headers,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      return { status: response.status, body: parseEngineJson(await response.text()) }
    } catch {
      return null
    }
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
    generic: "Ellmgate could not apply your organisation's configuration. Try again, and contact IT if it persists.",
  }

  export function messageFor(reason: BlockReason): string {
    return MESSAGES[reason]
  }
}
