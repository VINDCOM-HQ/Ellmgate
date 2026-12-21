import { createMemo, onCleanup, type Accessor } from "solid-js"
import { createStore } from "solid-js/store"
import type { EventFrame, HarnessLesson } from "@ellmgate-ai/sdk"
import { refusalCode } from "@/context/policy/refusal-code"
import { loopView, withProgress, type LoopBook } from "./improvement"
import { createTriggerResults, type TriggerInput } from "./use-trigger-results"

export type LessonDecision = "keep" | "discard"

type LessonCalls = {
  keep: (lessonId: string) => Promise<unknown>
  discard: (lessonId: string) => Promise<unknown>
}

type HarnessInput = TriggerInput & {
  listen: (handler: (frame: EventFrame) => void) => () => void
  lessons: Accessor<LessonCalls>
  onDecided: (decision: LessonDecision) => void
  onGone: () => void
  onFailed: () => void
}

export function createSessionHarness(input: HarnessInput) {
  const [state, setState] = createStore({
    loops: {} as LoopBook,
    settled: {} as Record<string, true>,
    dismissed: {} as Record<string, true>,
    deciding: undefined as string | undefined,
  })
  const triggers = createTriggerResults(input)

  const stop = input.listen((frame) => {
    if (frame.event === "harness.trigger.ran") triggers.record(frame.data)
    if (frame.event === "improvement.progress") setState("loops", (book) => withProgress(book, frame.data))
  })
  onCleanup(stop)

  const loop = createMemo(() => {
    const sessionId = input.sessionId()
    const event = sessionId ? state.loops[sessionId] : undefined
    return event && !state.dismissed[event.loopId] ? loopView(event) : undefined
  })

  const loopRunning = createMemo(() => {
    const sessionId = input.sessionId()
    const event = sessionId ? state.loops[sessionId] : undefined
    return event !== undefined && event.phase !== "finished"
  })

  const pendingLesson = createMemo(() => {
    const lesson = loop()?.pendingLesson
    return lesson && !state.settled[lesson.id] ? lesson : undefined
  })

  const settle = (lessonId: string) => setState("settled", lessonId, true)

  const decide = async (lesson: HarnessLesson, decision: LessonDecision) => {
    if (state.deciding) return
    setState("deciding", lesson.id)
    try {
      const calls = input.lessons()
      await (decision === "keep" ? calls.keep(lesson.id) : calls.discard(lesson.id))
      settle(lesson.id)
      input.onDecided(decision)
    } catch (error) {
      if (refusalCode(error) !== "not_found") return input.onFailed()
      settle(lesson.id)
      input.onGone()
    } finally {
      setState("deciding", undefined)
    }
  }

  return {
    triggersFor: triggers.triggersFor,
    loop,
    loopRunning,
    pendingLesson,
    deciding: () => state.deciding,
    decide,
    dismissLoop: (loopId: string) => setState("dismissed", loopId, true),
  }
}
