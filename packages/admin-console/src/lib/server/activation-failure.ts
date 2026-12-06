import { ActivationContractError, ActivationHttpError, ActivationTransportError } from "#lib/server/activation-http.ts"

export type ActivationFailureReply = { readonly status: number; readonly error: string }

const CONTRACT_TEXT = "The activation server returned a response this console cannot read. Try again later."

export function activationFailureReply(error: unknown, fallback: ActivationFailureReply): ActivationFailureReply {
  if (error instanceof ActivationHttpError) return { status: error.body.status, error: error.body.message }
  if (error instanceof ActivationTransportError) return { status: 502, error: error.message }
  if (error instanceof ActivationContractError) return { status: 502, error: CONTRACT_TEXT }
  return fallback
}
