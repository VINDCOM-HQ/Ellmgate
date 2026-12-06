import z from "zod"
import { engineErrorOf, parseEngineJson } from "@ellmgate-ai/sdk/engine-http"
import { SignInSettings } from "./sign-in-settings"

export namespace EngineSignInSettings {
  export const PATH = "/api/v1/sign-in/settings"

  export const ErrorCode = z.enum([
    "enrolled_device_required",
    "console_misconfigured",
    "console_mismatch",
    "console_response_too_large",
    "console_unavailable",
    "sign_in_settings_unverified",
    "trust_store_set_aside",
    "enrolled_console_mismatch",
    "machine_policy_invalid",
    "enrollment_state_unavailable",
    "internal_error",
    "local_transport_required",
    "origin_forbidden",
    "unauthorized",
    "client_api_unsupported",
    "engine_update_required",
  ])
  export type Code = z.infer<typeof ErrorCode> | "engine_unreachable" | "unexpected_reply"

  export type Request = {
    readonly operationId: "getSignInSettings"
    readonly method: "GET"
    readonly path: typeof PATH
  }

  export type Reply = { readonly status: number; readonly body: string }

  export type Transport = (request: Request) => Promise<Reply>

  export type Result =
    | { readonly ok: true; readonly value: SignInSettings.Document }
    | { readonly ok: false; readonly code: Code }

  export const REQUEST: Request = { operationId: "getSignInSettings", method: "GET", path: PATH }

  const DataEnvelope = z.strictObject({ data: z.unknown() })

  export function interpret(reply: Reply, options: SignInSettings.ParseOptions): Result {
    const body = parseEngineJson(reply.body)
    if (reply.status === 200) {
      const envelope = DataEnvelope.safeParse(body)
      const settings = envelope.success ? SignInSettings.parse(envelope.data.data, options) : null
      return settings ? { ok: true, value: settings } : { ok: false, code: "unexpected_reply" }
    }
    const refusal = engineErrorOf(reply.status, body)
    const code = refusal ? ErrorCode.safeParse(refusal.code) : null
    return code?.success ? { ok: false, code: code.data } : { ok: false, code: "unexpected_reply" }
  }

  export async function fetch(transport: Transport, options: SignInSettings.ParseOptions): Promise<Result> {
    const reply = await transport(REQUEST).catch(() => null)
    return reply ? interpret(reply, options) : { ok: false, code: "engine_unreachable" }
  }
}
