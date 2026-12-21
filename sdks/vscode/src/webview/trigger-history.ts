import type { z } from "zod"
import type { zHarnessTriggerRanEvent, zTriggerResult } from "@ellmgate-ai/sdk/engine-zod"
import { MAX_TRIGGER_RESULTS } from "../panel/protocol-harness"

export { MAX_TRIGGER_RESULTS }

export type TriggerRan = z.infer<typeof zHarnessTriggerRanEvent>
export type TriggerResult = z.infer<typeof zTriggerResult>

export type TriggerResultView = TriggerRan & {
  readonly afterMessageId?: string
  readonly at?: number
}

function eventView(result: TriggerRan): TriggerRan {
  const { resultId, sessionId, rootSessionId, event, action, name, outcome, exitCode, childSessionId } = result
  return {
    resultId,
    sessionId,
    event,
    action,
    name,
    outcome,
    ...(rootSessionId ? { rootSessionId } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
    ...(childSessionId ? { childSessionId } : {}),
  }
}

function timeOf(createdAt: string): Pick<TriggerResultView, "at"> {
  const at = Date.parse(createdAt)
  return Number.isFinite(at) ? { at } : {}
}

function storedView(result: TriggerResult): TriggerResultView {
  return {
    ...eventView(result),
    ...(result.messageId ? { afterMessageId: result.messageId } : {}),
    ...timeOf(result.createdAt),
  }
}

function byTime(first: TriggerResultView, second: TriggerResultView): number {
  return (first.at ?? Number.MAX_SAFE_INTEGER) - (second.at ?? Number.MAX_SAFE_INTEGER)
}

function newest(results: readonly TriggerResultView[]): readonly TriggerResultView[] {
  return results.slice(-MAX_TRIGGER_RESULTS)
}

export function withLiveResult(
  current: readonly TriggerResultView[],
  result: TriggerRan,
  afterMessageId: string | undefined,
  receivedAt: number | undefined,
): readonly TriggerResultView[] {
  if (current.some((shown) => shown.resultId === result.resultId)) return current
  const view: TriggerResultView = {
    ...eventView(result),
    ...(afterMessageId ? { afterMessageId } : {}),
    ...(receivedAt !== undefined ? { at: receivedAt } : {}),
  }
  return newest([...current, view])
}

export function withEarlierResults(
  current: readonly TriggerResultView[],
  earlier: readonly TriggerResult[],
): readonly TriggerResultView[] {
  const listed = new Map(earlier.map((result) => [result.resultId, storedView(result)]))
  const kept = current.filter((shown) => !listed.has(shown.resultId))
  return newest([...kept, ...listed.values()].sort(byTime))
}
