export const DICTATION_SILENCE_TIMEOUT_MS = 10_000
export const DICTATION_MAX_DURATION_MS = 120_000

export type ListeningLimits = {
  silenceTimeoutMs: number | null
  maxDurationMs: number | null
}

export const DICTATION_LIMITS: ListeningLimits = Object.freeze({
  silenceTimeoutMs: DICTATION_SILENCE_TIMEOUT_MS,
  maxDurationMs: DICTATION_MAX_DURATION_MS,
})

export const CONTINUOUS_LISTENING: ListeningLimits = Object.freeze({
  silenceTimeoutMs: null,
  maxDurationMs: null,
})

export type StopReason = "manual" | "silence" | "max-duration" | "hidden" | "blur" | "error" | "cleanup"

type SignalTarget = Pick<EventTarget, "addEventListener" | "removeEventListener">

export type PageSignals = {
  window?: SignalTarget
  document?: SignalTarget & { readonly hidden: boolean; hasFocus?: () => boolean }
}

export function createTimer() {
  const slot = { handle: undefined as ReturnType<typeof setTimeout> | undefined }
  const cancel = () => {
    if (slot.handle === undefined) return
    clearTimeout(slot.handle)
    slot.handle = undefined
  }
  const schedule = (run: () => void, ms: number) => {
    cancel()
    slot.handle = setTimeout(() => {
      slot.handle = undefined
      run()
    }, ms)
  }
  return { schedule, cancel }
}

export function defaultPageSignals(): PageSignals {
  return {
    window: typeof window === "undefined" ? undefined : window,
    document: typeof document === "undefined" ? undefined : document,
  }
}

type GuardOptions = {
  page: PageSignals
  onExpire: (reason: StopReason) => void
}

export function createSessionGuard(opts: GuardOptions) {
  const silence = createTimer()
  const deadline = createTimer()
  const state = { armed: false, limits: CONTINUOUS_LISTENING }

  const expire = (reason: StopReason) => {
    if (!state.armed) return
    opts.onExpire(reason)
  }

  const scheduleSilence = () => {
    const ms = state.limits.silenceTimeoutMs
    if (ms === null) return
    silence.schedule(() => expire("silence"), ms)
  }

  const arm = (limits: ListeningLimits) => {
    state.armed = true
    state.limits = limits
    deadline.cancel()
    if (limits.maxDurationMs !== null) deadline.schedule(() => expire("max-duration"), limits.maxDurationMs)
    silence.cancel()
    scheduleSilence()
  }

  const heard = () => {
    if (state.armed) scheduleSilence()
  }

  const disarm = () => {
    state.armed = false
    silence.cancel()
    deadline.cancel()
  }

  const pageHidden = () => opts.page.document?.hidden === true

  const inactiveReason = (): StopReason | undefined => {
    if (pageHidden()) return "hidden"
    const focused = opts.page.document?.hasFocus?.() ?? true
    return focused ? undefined : "blur"
  }

  const onVisibility = () => {
    if (pageHidden()) expire("hidden")
  }
  const onBlur = () => expire("blur")

  opts.page.document?.addEventListener("visibilitychange", onVisibility)
  opts.page.window?.addEventListener("blur", onBlur)

  const dispose = () => {
    disarm()
    opts.page.document?.removeEventListener("visibilitychange", onVisibility)
    opts.page.window?.removeEventListener("blur", onBlur)
  }

  return { arm, heard, disarm, inactiveReason, dispose }
}
