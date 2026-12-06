export const SIGN_IN_LIMITED_STATUS = 429

export const MAX_SIGN_IN_WAIT_MS = 310_000

export const UNSTATED_RETRY_AFTER_MS = 60_000

const WAIT_MARGIN_MS = 1000

export const SIGN_IN_LIMIT_RULE =
  "the console allows ten password sign-ins per account and per client address in five minutes, counting browser sessions, app sign-ins and step-ups, and the harness never weakens that limit"

export type LimitedReply = { readonly status: number; readonly retryAfter: string | null }

export type SignInLimitDeps = {
  readonly sleep: (ms: number) => Promise<void>
  readonly notice: (message: string) => void
  readonly now: () => number
}

export const SIGN_IN_LIMIT_DEPS: SignInLimitDeps = {
  sleep: (ms) => Bun.sleep(ms),
  notice: (message) => process.stderr.write(`control conformance: ${message}\n`),
  now: () => Date.now(),
}

export class SignInLimitError extends Error {
  override readonly name = "SignInLimitError"
}

export function retryAfterMs(value: string | null, nowMs: number): number | null {
  if (value === null) return null
  const trimmed = value.trim()
  if (/^\d{1,9}$/.test(trimmed)) return Number(trimmed) * 1000
  const at = Date.parse(trimmed)
  return Number.isNaN(at) ? null : Math.max(0, at - nowMs)
}

function seconds(ms: number): number {
  return Math.ceil(ms / 1000)
}

export async function withinSignInLimit<T extends LimitedReply>(
  label: string,
  attempt: () => Promise<T>,
  deps: SignInLimitDeps = SIGN_IN_LIMIT_DEPS,
): Promise<T> {
  const first = await attempt()
  if (first.status !== SIGN_IN_LIMITED_STATUS) return first
  const stated = retryAfterMs(first.retryAfter, deps.now())
  const waitMs = Math.min(stated ?? UNSTATED_RETRY_AFTER_MS, MAX_SIGN_IN_WAIT_MS)
  const source = stated === null ? "no Retry-After, so the harness waits" : "its Retry-After of"
  deps.notice(
    `the console sign-in rate limit refused ${label} (429); ${source} ${seconds(waitMs)} s once before trying again`,
  )
  await deps.sleep(waitMs + WAIT_MARGIN_MS)
  const second = await attempt()
  if (second.status !== SIGN_IN_LIMITED_STATUS) return second
  throw new SignInLimitError(
    `the console sign-in rate limit refused ${label} again (429) after the harness waited ${seconds(waitMs)} s once: ${SIGN_IN_LIMIT_RULE}. ` +
      "Wait five minutes before the next run, or run fewer principal, clock and engine restart cases back to back",
  )
}
