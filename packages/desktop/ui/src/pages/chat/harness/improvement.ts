import type { HarnessLesson, ImprovementPhase, ImprovementProbeStatus, ImprovementProgressEvent } from "@ellmgate-ai/sdk"
import type { ChipTone } from "@ellmgate-ai/ui/feedback/chip"
import { formatUsd } from "./session-cost"

export const MAX_LOOPS = 32

export type AttemptView = {
  readonly index: number
  readonly sessionId: string
  readonly status: ImprovementProbeStatus
  readonly cost: string
}

export type LoopView = {
  readonly loopId: string
  readonly phase: ImprovementPhase
  readonly attempts: readonly AttemptView[]
  readonly spent: string
  readonly ceiling: string
  readonly percent: number
  readonly finished: boolean
  readonly pendingLesson: HarnessLesson | undefined
}

export type LoopBook = Readonly<Record<string, ImprovementProgressEvent>>

function spendPercent(spent: number, ceiling: number): number {
  if (!Number.isFinite(ceiling) || ceiling <= 0 || !Number.isFinite(spent) || spent <= 0) return 0
  return Math.min(100, Math.round((spent / ceiling) * 100))
}

export function loopView(event: ImprovementProgressEvent): LoopView {
  return {
    loopId: event.loopId,
    phase: event.phase,
    attempts: event.probes
      .toSorted((a, b) => a.index - b.index)
      .map((probe) => ({
        index: probe.index,
        sessionId: probe.sessionId,
        status: probe.status,
        cost: formatUsd(probe.costUsd),
      })),
    spent: formatUsd(event.costUsd),
    ceiling: formatUsd(event.ceilingUsd),
    percent: spendPercent(event.costUsd, event.ceilingUsd),
    finished: event.phase === "finished",
    pendingLesson: event.pendingLesson,
  }
}

export function withProgress(book: LoopBook, event: ImprovementProgressEvent): LoopBook {
  const { [event.sessionId]: _replaced, ...others } = book
  const ids = Object.keys(others)
  const kept = ids.length >= MAX_LOOPS ? Object.fromEntries(Object.entries(others).slice(1)) : others
  return { ...kept, [event.sessionId]: event }
}

const TONES: Readonly<Record<ImprovementProbeStatus, ChipTone | undefined>> = {
  waiting: undefined,
  running: "info",
  finished: "success",
  failed: "danger",
  stopped: "warning",
}

export const attemptTone = (status: ImprovementProbeStatus) => TONES[status]
