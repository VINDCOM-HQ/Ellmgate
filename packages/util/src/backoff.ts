export type BackoffPolicy = {
  readonly tries?: number
  readonly firstWaitMs?: number
  readonly growth?: number
  readonly longestWaitMs?: number
  readonly shouldRetry?: (failure: unknown) => boolean
}

const DEFAULT_POLICY = {
  tries: 3,
  firstWaitMs: 500,
  growth: 2,
  longestWaitMs: 10_000,
} as const

const TRANSIENT_NETWORK_FAILURE =
  /failed to fetch|load failed|network (?:request failed|connection was lost)|socket hang up|econn(?:reset|refused)|etimedout/i

export function isTransientNetworkFailure(failure: unknown): boolean {
  if (!failure) return false
  const text = failure instanceof Error ? failure.message : String(failure)
  return TRANSIENT_NETWORK_FAILURE.test(text)
}

function waitBefore(retryNumber: number, policy: Required<Omit<BackoffPolicy, "shouldRetry">>): number {
  return Math.min(policy.firstWaitMs * policy.growth ** retryNumber, policy.longestWaitMs)
}

const sleep = (ms: number) => new Promise<void>((wake) => setTimeout(wake, ms))

export async function withBackoff<T>(task: () => Promise<T>, policy: BackoffPolicy = {}): Promise<T> {
  const timing = { ...DEFAULT_POLICY, ...policy }
  const shouldRetry = policy.shouldRetry ?? isTransientNetworkFailure
  for (let retryNumber = 0; ; retryNumber += 1) {
    try {
      return await task()
    } catch (failure) {
      const outOfTries = retryNumber + 1 >= timing.tries
      if (outOfTries || !shouldRetry(failure)) throw failure
      await sleep(waitBefore(retryNumber, timing))
    }
  }
}
