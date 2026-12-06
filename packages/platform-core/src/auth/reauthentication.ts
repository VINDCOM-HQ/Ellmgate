import z from "zod"

export namespace Reauthentication {
  export const SESSION_EXPIRED = "session_expired"
  export const REAUTHENTICATION_REQUIRED = "reauthentication_required"
  export const SIGN_IN_NOT_ACCEPTED_MESSAGE =
    "Ellmgate still can't accept your sign-in after you signed in again. Ask IT to check your organisation's sign-in provider settings for Ellmgate."

  export const Code = z.enum([SESSION_EXPIRED, REAUTHENTICATION_REQUIRED])
  export type Code = z.infer<typeof Code>

  export type Outcome = "sign_in_again" | "sign_in_not_accepted"

  export type ClientIdentity = { readonly agentType: string; readonly agentVersion: string }

  export const EndReason = z.enum(["signed_out", "idp_refused"])
  export type EndReason = z.infer<typeof EndReason>

  export const SIGN_OUT_PATH = "/api/v1/sign-in"

  export type HandOffBody = {
    readonly bearer: string
    readonly agentType: string
    readonly agentVersion: string
    readonly interactive?: true
    readonly authenticatedAt?: string
  }

  const IdTokenAuthTime = z.object({ auth_time: z.number().int().nonnegative() })

  export type SignOutQuery = { readonly endReason?: EndReason }

  const Answer = z.object({ code: Code })

  export function code(answer: unknown): Code | null {
    const parsed = Answer.safeParse(answer)
    return parsed.success ? parsed.data.code : null
  }

  export function outcome(code: Code, interactiveHandOffRefused: boolean): Outcome {
    return code === REAUTHENTICATION_REQUIRED && interactiveHandOffRefused ? "sign_in_not_accepted" : "sign_in_again"
  }

  export function authenticatedAtOf(idTokenClaims: unknown): string | undefined {
    const parsed = IdTokenAuthTime.safeParse(idTokenClaims)
    return parsed.success ? new Date(parsed.data.auth_time * 1000).toISOString() : undefined
  }

  export function handOffBody(
    bearer: string,
    client: ClientIdentity,
    interactive: boolean,
    authenticatedAt?: string,
  ): HandOffBody {
    const base = interactive ? { bearer, ...client, interactive: true as const } : { bearer, ...client }
    return authenticatedAt ? { ...base, authenticatedAt } : base
  }

  export function signOutQuery(endReason?: EndReason): SignOutQuery {
    return endReason ? { endReason } : {}
  }
}
