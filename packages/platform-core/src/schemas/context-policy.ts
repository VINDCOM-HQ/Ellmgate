import z from "zod"

export namespace ContextPolicy {
  export const Runtime = z.enum(["engine_real", "engine_estimate", "engine_headroom", "gateway", "assistant"])
  export type Runtime = z.infer<typeof Runtime>

  export const ENGINE_OUTPUT_RESERVATION_MAX = 32_000
  export const UNKNOWN_MODEL_CONTEXT_TOKENS = 128_000

  export const DEFAULT_RATIO: Record<Runtime, number> = {
    engine_real: 1,
    engine_estimate: 0.9,
    engine_headroom: 0.7,
    gateway: 0.85,
    assistant: 0.85,
  }

  export const OVERFLOW_MESSAGE =
    "This conversation is too long for the selected model. Compact it or start a new session."
  export const AUTO_OFF_SUFFIX = "Automatic compaction is turned off by your organisation."
  export const COMPACTED_NOTICE = "Earlier messages were summarised to make room."

  export type Limits = {
    readonly context: number
    readonly input?: number
    readonly output: number
  }

  function positive(value: number | undefined): number | undefined {
    return value !== undefined && value > 0 ? value : undefined
  }

  function isEngine(runtime: Runtime): boolean {
    return runtime === "engine_real" || runtime === "engine_estimate" || runtime === "engine_headroom"
  }

  export function engineOutputReservation(output: number): number {
    const configured = positive(output)
    return configured === undefined
      ? ENGINE_OUTPUT_RESERVATION_MAX
      : Math.min(configured, ENGINE_OUTPUT_RESERVATION_MAX)
  }

  export function usableTokens(runtime: Runtime, limits: Limits): number {
    if (isEngine(runtime)) {
      const context = positive(limits.context) ?? (runtime === "engine_estimate" ? UNKNOWN_MODEL_CONTEXT_TOKENS : 0)
      if (context === 0) return 0
      return positive(limits.input) ?? context - engineOutputReservation(limits.output)
    }
    if (limits.context <= 0) return 0
    return Math.max(0, limits.context - limits.output)
  }

  export function ratio(runtime: Runtime, thresholdPercent: number | null): number {
    const configured = thresholdPercent === null ? DEFAULT_RATIO[runtime] : thresholdPercent / 100
    return runtime === "engine_headroom" ? Math.min(DEFAULT_RATIO.engine_headroom, configured) : configured
  }

  export function evaluate(
    runtime: Runtime,
    limits: Limits,
    promptTokens: number,
    thresholdPercent: number | null,
  ): boolean {
    const usable = usableTokens(runtime, limits)
    if (usable <= 0) return false
    const limit = usable * ratio(runtime, thresholdPercent)
    return runtime === "engine_headroom" ? promptTokens < limit : promptTokens > limit
  }

  export function overflowMessage(autoCompactionOff: boolean): string {
    return autoCompactionOff ? `${OVERFLOW_MESSAGE} ${AUTO_OFF_SUFFIX}` : OVERFLOW_MESSAGE
  }
}
