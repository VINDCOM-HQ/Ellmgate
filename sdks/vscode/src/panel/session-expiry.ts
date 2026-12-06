import { Reauthentication } from "@vindcom/platform-core/auth/reauthentication"
import { EngineEvent } from "./engine-events"
import { refusalOf } from "./engine-v1"

const MAX_BODY_CHARS = 4096

export function isSessionExpiredEvent(event: string): boolean {
  return event === EngineEvent.signInExpired
}

export function sessionExpiryCode(status: number, body: string): Reauthentication.Code | null {
  if (status !== 401 || body.length === 0 || body.length > MAX_BODY_CHARS) return null
  try {
    return Reauthentication.code(refusalOf(status, JSON.parse(body)))
  } catch {
    return null
  }
}

export function isSessionExpiredReply(status: number, body: string): boolean {
  return sessionExpiryCode(status, body) !== null
}

export type FreshSignInSteps = {
  readonly dropBearer: () => void
  readonly clearStoredTokens: () => Promise<void>
  readonly requireFreshSignIn: () => void
  readonly askToSignIn: () => void
}

export type ReauthenticationSteps = FreshSignInSteps & {
  readonly explainSignInNotAccepted: (message: string) => void
}

export async function forceFreshSignIn(steps: FreshSignInSteps): Promise<void> {
  steps.dropBearer()
  await steps.clearStoredTokens().catch(() => undefined)
  steps.requireFreshSignIn()
  steps.askToSignIn()
}

export async function handleReauthentication(
  code: Reauthentication.Code,
  lastSignInWasFresh: boolean,
  steps: ReauthenticationSteps,
): Promise<void> {
  if (Reauthentication.outcome(code, lastSignInWasFresh) === "sign_in_again") {
    await forceFreshSignIn(steps)
    return
  }
  steps.dropBearer()
  await steps.clearStoredTokens().catch(() => undefined)
  steps.explainSignInNotAccepted(Reauthentication.SIGN_IN_NOT_ACCEPTED_MESSAGE)
}
