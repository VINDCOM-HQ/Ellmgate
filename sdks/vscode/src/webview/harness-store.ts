import type { z } from "zod"
import type { zImprovementProgressEvent } from "@ellmgate-ai/sdk/engine-zod"
import type { HarnessLesson, SessionUsage, SubAgentRun } from "../panel/harness-types"
import type { EngineFrame, HostToWebviewMessage } from "../panel/protocol"
import type { OpenedSession } from "../panel/protocol-harness"
import { withEarlierResults, withLiveResult, type TriggerResultView } from "./trigger-history"

export { MAX_TRIGGER_RESULTS, type TriggerRan, type TriggerResultView } from "./trigger-history"

export type ImprovementProgress = z.infer<typeof zImprovementProgressEvent>

export interface HarnessState {
  subAgents: SubAgentRun[]
  usage?: SessionUsage
  triggerResults: readonly TriggerResultView[]
  improvement?: ImprovementProgress
  improvementDismissed?: string
  lessonDecision?: { id: string; phase: "pending" | "retry" }
  lessonsOpen: boolean
  lessons?: HarnessLesson[]
  confirmingClear: boolean
  returnSessionId?: string
  openedSession?: OpenedSession
}

type HarnessContext = HarnessState & {
  activeSessionId?: string
  selectedAgent?: string
  agents: ReadonlyArray<{ name: string; improvementOffered?: boolean }>
  messages: ReadonlyArray<{ id: string }>
  sessions: ReadonlyArray<{ id: string; title: string }>
}

export type HarnessAction =
  | { kind: "decideLesson"; lessonId: string }
  | { kind: "dismissImprovement" }
  | { kind: "toggleLessons" }
  | { kind: "askClearLessons" }
  | { kind: "cancelClearLessons" }
  | { kind: "openSubAgent"; sessionId: string }

export const initialHarness: HarnessState = {
  subAgents: [],
  triggerResults: [],
  lessonsOpen: false,
  confirmingClear: false,
}

export function sessionHarness<S extends HarnessContext>(state: S, activeId: string | undefined): S {
  if (activeId === state.activeSessionId) return state
  return {
    ...state,
    subAgents: [],
    usage: undefined,
    triggerResults: [],
    improvement: undefined,
    lessonDecision: undefined,
    returnSessionId: activeId === state.returnSessionId ? undefined : state.returnSessionId,
    openedSession: state.openedSession?.id === activeId ? state.openedSession : undefined,
  }
}

export function resetHarness<S extends HarnessContext>(state: S): S {
  return { ...sessionHarness(state, undefined), returnSessionId: undefined }
}

export function ownCost(state: HarnessState): SessionUsage | undefined {
  return state.usage
}

export function mainChatReturn(state: HarnessContext): string | undefined {
  const back = state.returnSessionId
  const parent = state.openedSession?.id === state.activeSessionId ? state.openedSession?.parentId : undefined
  return back === parent ? undefined : back
}

export function improvementShown(state: HarnessState): ImprovementProgress | undefined {
  const loop = state.improvement
  return loop && loop.loopId !== state.improvementDismissed ? loop : undefined
}

function loopRuns(state: HarnessContext): boolean {
  const loop = state.improvement
  return loop !== undefined && loop.sessionId === state.activeSessionId && loop.phase !== "finished"
}

function inSubAgent(state: HarnessContext): boolean {
  const opened = state.openedSession
  return opened !== undefined && opened.id === state.activeSessionId && opened.parentId !== undefined
}

export function improveOffered(state: HarnessContext): boolean {
  const agent = state.agents.find((entry) => entry.name === state.selectedAgent)
  return agent?.improvementOffered === true && !inSubAgent(state) && !loopRuns(state)
}

export function reduceHarnessAction<S extends HarnessContext>(state: S, action: HarnessAction): S {
  switch (action.kind) {
    case "decideLesson":
      return { ...state, lessonDecision: { id: action.lessonId, phase: "pending" } }
    case "dismissImprovement":
      return { ...state, improvementDismissed: state.improvement?.loopId }
    case "toggleLessons":
      return { ...state, lessonsOpen: !state.lessonsOpen, confirmingClear: false }
    case "askClearLessons":
      return { ...state, confirmingClear: true }
    case "cancelClearLessons":
      return { ...state, confirmingClear: false }
    case "openSubAgent":
      return {
        ...state,
        returnSessionId: state.returnSessionId ?? state.activeSessionId,
        openedSession: subAgentOpened(state, action.sessionId) ?? state.openedSession,
      }
  }
}

function titleOf(state: HarnessContext, sessionId: string): string | undefined {
  return state.subAgents.find((run) => run.sessionId === sessionId)?.title ??
    state.sessions.find((session) => session.id === sessionId)?.title ??
    (state.openedSession?.id === sessionId ? state.openedSession.title : undefined)
}

function subAgentOpened(state: HarnessContext, sessionId: string): OpenedSession | undefined {
  const run = state.subAgents.find((entry) => entry.sessionId === sessionId)
  if (!run) return undefined
  const parentTitle = titleOf(state, run.parentId)
  return { id: run.sessionId, title: run.title, parentId: run.parentId, ...(parentTitle ? { parentTitle } : {}) }
}

function renamed(opened: OpenedSession | undefined, session: { id: string; title: string; parentId?: string }) {
  if (opened?.id !== session.id) return opened
  return { ...opened, title: session.title, ...(session.parentId ? { parentId: session.parentId } : {}) }
}

type HarnessHostMessage = Extract<
  HostToWebviewMessage,
  { type: "session.agents.loaded" | "lesson.decision.finished" | "lessons.loaded" | "trigger.results.loaded" }
>

export function reduceHarnessHost<S extends HarnessContext>(state: S, message: HarnessHostMessage): S {
  switch (message.type) {
    case "session.agents.loaded":
      if (message.sessionId !== state.activeSessionId) return state
      return {
        ...state,
        subAgents: message.runs ?? state.subAgents,
        usage: message.usage === undefined ? state.usage : (message.usage ?? undefined),
        openedSession: message.opened ?? state.openedSession,
      }
    case "lesson.decision.finished":
      return decided(state, message)
    case "lessons.loaded":
      return { ...state, lessons: message.lessons }
    case "trigger.results.loaded": {
      if (message.sessionId !== state.activeSessionId) return state
      return { ...state, triggerResults: withEarlierResults(state.triggerResults, message.results) }
    }
  }
}

function decided<S extends HarnessContext>(
  state: S,
  message: Extract<HostToWebviewMessage, { type: "lesson.decision.finished" }>,
): S {
  if (!message.success) return { ...state, lessonDecision: { id: message.lessonId, phase: "retry" } }
  const loop = state.improvement
  const settled = loop?.pendingLesson?.id === message.lessonId ? { ...loop, pendingLesson: undefined } : loop
  return {
    ...state,
    improvement: settled,
    lessonDecision: state.lessonDecision?.id === message.lessonId ? undefined : state.lessonDecision,
    lessons: message.decision === "discard"
      ? state.lessons?.filter((lesson) => lesson.id !== message.lessonId)
      : state.lessons,
  }
}

function inTree(state: HarnessContext, sessionId: string, rootSessionId: string | undefined): boolean {
  const open = state.activeSessionId
  if (open === undefined) return false
  if (sessionId === open || rootSessionId === open) return true
  return state.subAgents.some((run) => run.sessionId === sessionId)
}

export function reduceHarnessFrame<S extends HarnessContext>(
  state: S,
  frame: EngineFrame,
  receivedAt?: number,
): S | undefined {
  switch (frame.event) {
    case "harness.trigger.ran": {
      if (!inTree(state, frame.data.sessionId, frame.data.rootSessionId)) return state
      const shown = withLiveResult(state.triggerResults, frame.data, state.messages.at(-1)?.id, receivedAt)
      return shown === state.triggerResults ? state : { ...state, triggerResults: shown }
    }
    case "improvement.progress": {
      if (frame.data.sessionId !== state.activeSessionId) return state
      const lessonChanged = state.lessonDecision && state.lessonDecision.id !== frame.data.pendingLesson?.id
      return { ...state, improvement: frame.data, lessonDecision: lessonChanged ? undefined : state.lessonDecision }
    }
    case "session.changed": {
      const session = frame.data.session
      if (session.id !== state.activeSessionId) return undefined
      if (!session.usage && state.openedSession?.id !== session.id) return undefined
      return { ...state, usage: session.usage ?? state.usage, openedSession: renamed(state.openedSession, session) }
    }
    default:
      return undefined
  }
}
