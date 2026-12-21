import type {
  AgentMode,
  AgentSummary,
  BootAction,
  BootProblem,
  BootStage,
  ContextRef,
  EngineFrame,
  HostToWebviewMessage,
  LicenseBlockedCode,
  PanelFailureCode,
  PendingQuestion,
  SessionPlanItem,
  PromptAttachment,
  SessionSummary,
  SignInMethod,
  SignInNotice,
  SignInStep,
} from "../panel/protocol"
import type { z } from "zod"
import type { zBackgroundProcess, zPolicyHold } from "@ellmgate-ai/sdk/engine-zod"
import { renderTurnRefusal } from "@ellmgate-ai/sdk/refusal-text"
import { shadowAiReportView, type ShadowAiReportView } from "@ellmgate-ai/sdk/device-report-view"
import { askedInSession } from "../panel/sub-agent-request"
import { accountSuspendedMessage } from "./account-error"
import { connectionReasonText, panelFailureText, signInFailureText, signInNoticeText } from "./panel-failure-text"
import { deviceKeyRefusalMessage } from "./device-key-refusal"
import { securityNotice } from "./security-notice"
import { budgetNoticeText, noticeOnce } from "@ellmgate-ai/sdk/budget-notice"
import { acceptsModelFile } from "@ellmgate-ai/sdk/model-file-input"
import { attachmentsRefusal, MODEL_ATTACHMENT_MESSAGE, omittedNotice } from "../panel/attachment-rules"
import { HOLD_SEND_BLOCKED, type ExecutionStatus } from "./policy-text"
import {
  initialHarness,
  reduceHarnessAction,
  reduceHarnessFrame,
  reduceHarnessHost,
  resetHarness,
  sessionHarness,
  type HarnessAction,
  type HarnessState,
} from "./harness-store"
import {
  removeBlock,
  snapshotToMessages,
  str,
  upsertBlock,
  upsertMessage,
  type TranscriptMessage,
  type WireBlock,
} from "./transcript-map"

export type { ToolInfo, ToolStatus, TranscriptMessage, TranscriptPart } from "./transcript-map"

export const COMPACTED_NOTICE = "Earlier messages were summarised to make room."

const MODE_ENTER_TARGETS: ReadonlyMap<string, string> = new Map([
  ["plan_enter", "plan"],
  ["spec_enter", "spec"],
  ["harness_enter", "harness"],
])

const MODE_EXIT_TOOLS: ReadonlySet<string> = new Set(["plan_exit", "spec_exit", "harness_exit"])

export type ConnectionState = "idle" | "starting" | "ready" | "restarting" | "failed"

export type BackgroundProcessView = z.infer<typeof zBackgroundProcess>

export type PolicyHoldView = { readonly action?: z.infer<typeof zPolicyHold>["class"]; readonly pending: boolean }

export interface ChatState extends HarnessState {
  initialised: boolean
  bootStage: BootStage
  bootProblem?: BootProblem
  mode: AgentMode
  connection: ConnectionState
  connectionReason?: string
  licenseBlocked: boolean
  licenseConfirmed: boolean
  blockedReason?: LicenseBlockedCode
  user?: { email?: string; name?: string }
  messages: TranscriptMessage[]
  transcriptView: number
  sessions: SessionSummary[]
  activeSessionId?: string
  agents: AgentSummary[]
  selectedAgent?: string
  streaming: boolean
  liveReasoningMessageId?: string
  awaitingPermission: boolean
  questions: PendingQuestion[]
  plan: SessionPlanItem[]
  questionReply?: { id: string; phase: "pending" | "retry" }
  transcriptFailed: boolean
  failedSessionId?: string
  error?: string
  notice?: string
  budgetNotices: ReadonlySet<string>
  context: ContextRef[]
  attachments: PromptAttachment[]
  loginRequired: boolean
  loginPending: boolean
  loginMethod: SignInMethod
  loginStep: SignInStep
  loginNotice?: string
  loginError?: string
  deviceReport?: ShadowAiReportView
  policyHold?: PolicyHoldView
  execution?: ExecutionStatus
  backgroundProcesses: BackgroundProcessView[]
  backgroundOpen: boolean
  confirmingStop?: string
  updateRequired: boolean
}

export type Action =
  | { kind: "host"; message: HostToWebviewMessage; receivedAt?: number }
  | { kind: "submit" }
  | { kind: "improve" }
  | HarnessAction
  | { kind: "questionReply"; questionId: string }
  | { kind: "dismissError" }
  | { kind: "removeContext"; index: number }
  | { kind: "addAttachments"; attachments: PromptAttachment[] }
  | { kind: "removeAttachment"; index: number }
  | { kind: "refuseAttachments"; message: string }
  | { kind: "selectAgent"; agent: string }
  | { kind: "bootAction"; action: BootAction }
  | { kind: "choosePolicy" }
  | { kind: "sendRefused" }
  | { kind: "toggleBackground" }
  | { kind: "askStop"; processId: string }
  | { kind: "cancelStop" }

export const initialState: ChatState = {
  ...initialHarness,
  initialised: false,
  bootStage: "starting_engine",
  mode: "community",
  connection: "idle",
  licenseBlocked: false,
  licenseConfirmed: false,
  messages: [],
  transcriptView: 0,
  sessions: [],
  agents: [],
  streaming: false,
  awaitingPermission: false,
  questions: [],
  plan: [],
  transcriptFailed: false,
  budgetNotices: new Set(),
  context: [],
  attachments: [],
  loginRequired: false,
  loginPending: false,
  loginMethod: "password",
  loginStep: "credentials",
  backgroundProcesses: [],
  backgroundOpen: false,
  updateRequired: false,
}

function switchesSession(state: ChatState, activeId: string | undefined): boolean {
  return activeId !== undefined && activeId !== state.activeSessionId
}

export function reduce(state: ChatState, action: Action): ChatState {
  switch (action.kind) {
    case "submit":
      return state.transcriptFailed || sendBlocked(state)
        ? state
        : {
            ...state,
            streaming: true,
            liveReasoningMessageId: undefined,
            error: undefined,
            context: [],
            attachments: [],
          }
    case "improve":
      return reduce(state, { kind: "submit" })
    case "decideLesson":
    case "dismissImprovement":
    case "toggleLessons":
    case "askClearLessons":
    case "cancelClearLessons":
    case "openSubAgent":
      return reduceHarnessAction(state, action)
    case "questionReply":
      return visibleQuestion(state)?.id === action.questionId
        ? { ...state, questionReply: { id: action.questionId, phase: "pending" } }
        : state
    case "dismissError":
      return { ...state, error: undefined, notice: undefined }
    case "removeContext":
      return { ...state, context: state.context.filter((_, index) => index !== action.index) }
    case "addAttachments":
      return withAttachments(state, action.attachments)
    case "removeAttachment":
      return { ...state, attachments: state.attachments.filter((_, index) => index !== action.index) }
    case "refuseAttachments":
      return { ...state, error: action.message }
    case "selectAgent":
      return { ...state, selectedAgent: action.agent }
    case "bootAction":
      return action.action === "retry"
        ? { ...state, initialised: false, bootProblem: undefined, bootStage: "starting_engine" }
        : state
    case "choosePolicy":
      return {
        ...state,
        streaming: true,
        liveReasoningMessageId: undefined,
        error: undefined,
        policyHold: state.policyHold ? { ...state.policyHold, pending: true } : undefined,
      }
    case "sendRefused":
      return state.policyHold ? { ...state, error: HOLD_SEND_BLOCKED } : state
    case "toggleBackground":
      return { ...state, backgroundOpen: !state.backgroundOpen, confirmingStop: undefined }
    case "askStop":
      return { ...state, confirmingStop: action.processId }
    case "cancelStop":
      return { ...state, confirmingStop: undefined }
    case "host":
      return reduceHost(state, action.message, action.receivedAt)
  }
}

type PolicyHoldWire = z.infer<typeof zPolicyHold>

function holdView(hold: PolicyHoldWire | null): PolicyHoldView | undefined {
  return hold?.acknowledgementRequired ? { action: hold.class, pending: false } : undefined
}

function forSession(state: ChatState, sessionId: string): boolean {
  return !state.activeSessionId || state.activeSessionId === sessionId
}

export function ownQuestionWaits(state: ChatState): boolean {
  return state.questions.some((question) => question.sessionId === state.activeSessionId)
}

export function visibleQuestion(state: ChatState): PendingQuestion | undefined {
  return state.questions.find((question) => question.sessionId === state.activeSessionId) ?? state.questions[0]
}

export function sendBlocked(state: ChatState): boolean {
  return state.updateRequired || state.policyHold !== undefined || ownQuestionWaits(state)
}

const ELEVATED_CLASS = "elevated_execution"

export function policyRetryOffered(action: string | undefined, execution: ExecutionStatus | undefined): boolean {
  if (action !== ELEVATED_CLASS) return true
  return execution !== undefined && !(execution.elevated && execution.effective === "refuse")
}

export type BootScreen = "loading" | "problem" | "chat"

export function bootScreen(state: ChatState): BootScreen {
  if (state.loginRequired) return "chat"
  if (state.bootProblem) return "problem"
  return state.initialised ? "chat" : "loading"
}

function defaultAgentName(agents: AgentSummary[]): string | undefined {
  return (agents.find((agent) => agent.isDefault) ?? agents[0])?.name
}

function opensFailureCard(state: ChatState, code: PanelFailureCode, sessionId: string | undefined): boolean {
  if (code !== "session_load_failed") return false
  const reloadingOpenSession = sessionId !== undefined && sessionId === state.activeSessionId
  return !(reloadingOpenSession && state.messages.length > 0)
}

function reduceHost(state: ChatState, message: HostToWebviewMessage, receivedAt?: number): ChatState {
  switch (message.type) {
    case "panel.initialised":
      return {
        ...state,
        initialised: true,
        mode: message.mode,
        licenseBlocked: message.licenseBlocked,
        blockedReason: message.blockedReason,
        user: message.user,
      }
    case "connection.status.changed":
      return {
        ...state,
        connection: message.state,
        connectionReason: message.code === undefined ? undefined : connectionReasonText(message.code),
        streaming: message.state === "failed" ? false : state.streaming,
        loginPending: message.state === "failed" ? false : state.loginPending,
      }
    case "boot.progress":
      return { ...state, initialised: false, bootStage: message.stage, bootProblem: undefined }
    case "boot.problem":
      return { ...state, initialised: true, bootProblem: message.problem, loginRequired: false, loginPending: false }
    case "sign_in.required":
      return {
        ...state,
        initialised: true,
        bootProblem: undefined,
        loginRequired: true,
        loginPending: false,
        loginMethod: message.method,
        loginStep: "credentials",
        loginNotice: undefined,
        loginError: undefined,
      }
    case "sign_in.completed":
      return {
        ...state,
        loginRequired: false,
        loginPending: false,
        loginStep: "credentials",
        loginNotice: undefined,
        loginError: undefined,
      }
    case "sign_in.step":
      return { ...state, loginPending: false, loginStep: message.step, ...signInNoticeFields(message.notice) }
    case "sign_in.started":
      return { ...state, loginPending: true, loginError: undefined }
    case "sign_in.failed":
      return { ...state, loginPending: false, loginError: signInFailureText(message.code) }
    case "license.changed":
      return {
        ...state,
        licenseBlocked: message.licenseBlocked,
        licenseConfirmed: true,
        blockedReason: message.blockedReason,
        error: message.licenseBlocked ? state.error : undefined,
      }
    case "panel.operation.failed":
      if (message.code === "improvement_unavailable") {
        return { ...state, error: panelFailureText(message.code), streaming: false }
      }
      return opensFailureCard(state, message.code, message.sessionId)
        ? {
            ...state,
            messages: [],
            activeSessionId: message.sessionId ?? state.activeSessionId,
            streaming: false,
            awaitingPermission: false,
            questions: [],
            plan: [],
            questionReply: undefined,
            transcriptFailed: true,
            failedSessionId: message.sessionId ?? state.activeSessionId,
          }
        : {
            ...state,
            error: panelFailureText(message.code),
            streaming: false,
            policyHold: state.policyHold ? { ...state.policyHold, pending: false } : undefined,
          }
    case "session.reset":
      return {
        ...resetHarness(state),
        policyHold: undefined,
        backgroundProcesses: [],
        confirmingStop: undefined,
        messages: [],
        activeSessionId: undefined,
        streaming: false,
        awaitingPermission: false,
        questions: [],
        plan: [],
        questionReply: undefined,
        transcriptFailed: false,
        failedSessionId: undefined,
        error: undefined,
      }
    case "session.list.changed": {
      const activeSessionId = message.activeId ?? state.activeSessionId
      return {
        ...sessionHarness(state, activeSessionId),
        ...(activeSessionId === state.activeSessionId ? {} : { questions: [], plan: [], questionReply: undefined }),
        sessions: message.sessions,
        activeSessionId,
      }
    }
    case "device_reports.changed":
      return { ...state, deviceReport: shadowAiReportView(message.reports) }
    case "agent.list.changed":
      return {
        ...state,
        agents: message.agents,
        selectedAgent: message.agents.some((a) => a.name === state.selectedAgent)
          ? state.selectedAgent
          : defaultAgentName(message.agents),
      }
    case "session.loaded":
      return {
        ...sessionHarness(state, message.activeId ?? state.activeSessionId),
        policyHold: message.activeId === state.activeSessionId ? state.policyHold : undefined,
        backgroundProcesses: message.activeId === state.activeSessionId ? state.backgroundProcesses : [],
        messages: snapshotToMessages(message.messages),
        liveReasoningMessageId: undefined,
        transcriptView: switchesSession(state, message.activeId) ? state.transcriptView + 1 : state.transcriptView,
        activeSessionId: message.activeId ?? state.activeSessionId,
        ...(message.activeId === state.activeSessionId ? {} : { questions: [], plan: [], questionReply: undefined }),
        streaming: false,
        awaitingPermission: false,
        transcriptFailed: false,
        failedSessionId: undefined,
        error: undefined,
      }
    case "session.work.loaded": {
      if (state.activeSessionId !== message.sessionId) return state
      const questions =
        message.questions
          ?.filter((question) => askedInSession(question, message.sessionId))
          .sort((a, b) => a.id.localeCompare(b.id)) ?? state.questions
      return {
        ...state,
        questions,
        plan: message.plan ?? state.plan,
        questionReply: questions.some((question) => question.id === state.questionReply?.id)
          ? state.questionReply
          : undefined,
      }
    }
    case "session.question.reply.finished":
      if (
        state.activeSessionId !== message.sessionId ||
        !state.questions.some((question) => question.id === message.questionId)
      ) {
        return state
      }
      return message.success
        ? removeQuestion(state, message.questionId)
        : { ...state, questionReply: { id: message.questionId, phase: "retry" } }
    case "context.added":
      return { ...state, context: dedupeContext([...state.context, message.context]) }
    case "attachments.added":
      return withAttachments(state, message.attachments)
    case "attachments.refused":
      return { ...state, error: message.message }
    case "engine.event.received":
      return reduceHarnessFrame(state, message.frame, receivedAt) ?? reduceFrame(state, message.frame)
    case "policy.hold.changed": {
      if (!forSession(state, message.sessionId)) return state
      const hold = holdView(message.hold)
      return { ...state, policyHold: hold, streaming: hold ? false : state.streaming }
    }
    case "background_processes.changed": {
      if (!forSession(state, message.sessionId)) return state
      const remaining = message.processes.some((process) => process.id === state.confirmingStop)
      return {
        ...state,
        backgroundProcesses: message.processes,
        confirmingStop: remaining ? state.confirmingStop : undefined,
      }
    }
    case "engine.update_required":
      return { ...state, updateRequired: true, streaming: false }
    case "execution.changed":
      return { ...state, execution: message.execution ?? undefined }
    case "session.agents.loaded":
    case "lesson.decision.finished":
    case "lessons.loaded":
    case "trigger.results.loaded":
      return reduceHarnessHost(state, message)
  }
}

function sessionIdOf(frame: EngineFrame): string | undefined {
  const data: Readonly<Record<string, unknown>> = frame.data
  const direct = str(data.sessionId)
  if (direct) return direct
  const nested = [data.message, data.block, data.approval, data.question]
  for (const candidate of nested) {
    if (typeof candidate !== "object" || candidate === null) continue
    const id = str((candidate as { sessionId?: unknown }).sessionId)
    if (id) return id
  }
  return undefined
}

function asksActiveSession(state: ChatState, frame: EngineFrame): boolean {
  if (frame.event === "question.requested") return askedInSession(frame.data.question, state.activeSessionId)
  if (frame.event === "question.answered" || frame.event === "question.dismissed") {
    return state.questions.some((question) => question.id === frame.data.questionId)
  }
  return false
}

function forActiveSession(state: ChatState, frame: EngineFrame): boolean {
  const sessionId = sessionIdOf(frame)
  return !sessionId || !state.activeSessionId || sessionId === state.activeSessionId || asksActiveSession(state, frame)
}

function reduceFrame(state: ChatState, frame: EngineFrame): ChatState {
  if (!forActiveSession(state, frame)) return state
  switch (frame.event) {
    case "message.changed":
      return { ...state, messages: upsertMessage(state.messages, frame.data.message) }
    case "message.deleted":
      return { ...state, messages: state.messages.filter((m) => m.id !== frame.data.messageId) }
    case "message.block.changed": {
      const block: WireBlock = frame.data.block
      const liveReasoningMessageId =
        state.streaming && block.type === "reasoning" && str(block.text)?.trim()
          ? str(block.messageId)
          : state.liveReasoningMessageId
      return followModeSwitch({ ...state, liveReasoningMessageId, messages: upsertBlock(state.messages, block) }, block)
    }
    case "message.block.deleted": {
      const messageId = str(frame.data.messageId)
      const blockId = str(frame.data.blockId)
      return messageId && blockId ? { ...state, messages: removeBlock(state.messages, messageId, blockId) } : state
    }
    case "session.turn.finished":
      return { ...state, streaming: false }
    case "session.turn.failed":
      return { ...state, streaming: false, error: extractError(frame.data.error) }
    case "session.context.compacted":
      return { ...state, notice: COMPACTED_NOTICE }
    case "session.dlp.redacted":
    case "session.secret.detected": {
      const notice = securityNotice(frame)
      return notice ? { ...state, notice } : state
    }
    case "session.attachments.omitted": {
      const notice = omittedNotice(frame.data.omittedCount)
      return notice ? { ...state, notice } : state
    }
    case "session.budget.warned": {
      const once = noticeOnce(state.budgetNotices, frame.data)
      return once.show ? { ...state, budgetNotices: once.seen, notice: budgetNoticeText(frame.data) } : state
    }
    case "approval.requested":
      return { ...state, awaitingPermission: true }
    case "question.requested": {
      const question = frame.data.question
      if (!askedInSession(question, state.activeSessionId) || state.questions.some((entry) => entry.id === question.id))
        return state
      return { ...state, questions: [...state.questions, question].sort((a, b) => a.id.localeCompare(b.id)) }
    }
    case "session.plan.changed":
      return state.activeSessionId === frame.data.sessionId ? { ...state, plan: frame.data.items } : state
    case "session.policy_blocked": {
      const hold = holdView(frame.data.hold)
      return hold ? { ...state, policyHold: hold, streaming: false } : state
    }
    case "approval.resolved":
      return { ...state, awaitingPermission: false }
    case "question.answered":
    case "question.dismissed":
      return state.questions.some((question) => question.id === frame.data.questionId)
        ? removeQuestion(state, frame.data.questionId)
        : state
    default:
      return state
  }
}

function removeQuestion(state: ChatState, id: string): ChatState {
  return {
    ...state,
    questions: state.questions.filter((question) => question.id !== id),
    questionReply: state.questionReply?.id === id ? undefined : state.questionReply,
  }
}

function followModeSwitch(state: ChatState, block: WireBlock): ChatState {
  if (str(block.type) !== "tool_call" || block.progress?.status !== "succeeded") return state
  const tool = str(block.toolName) ?? ""
  const target = MODE_EXIT_TOOLS.has(tool) ? defaultAgentName(state.agents) : MODE_ENTER_TARGETS.get(tool)
  if (!target || !state.agents.some((agent) => agent.name === target)) return state
  return { ...state, selectedAgent: target }
}

export function selectedFileInput(state: ChatState) {
  return state.agents.find((agent) => agent.name === state.selectedAgent)?.fileInput
}

export function hasUnsupportedAttachments(state: ChatState): boolean {
  const input = selectedFileInput(state)
  return state.attachments.some((file) => !acceptsModelFile(file.mediaType, input))
}

function withAttachments(state: ChatState, added: readonly PromptAttachment[]): ChatState {
  const input = selectedFileInput(state)
  const accepted = added.filter((file) => acceptsModelFile(file.mediaType, input))
  const attachments = [...state.attachments, ...accepted]
  const refusal = attachmentsRefusal(attachments)
  if (refusal) return { ...state, error: refusal }
  return { ...state, attachments, error: accepted.length !== added.length ? MODEL_ATTACHMENT_MESSAGE : undefined }
}

function dedupeContext(context: ContextRef[]): ContextRef[] {
  const seen = new Set<string>()
  const result: ContextRef[] = []
  for (const ref of context) {
    const key = `${ref.path}:${ref.startLine ?? ""}:${ref.endLine ?? ""}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push(ref)
  }
  return result
}

function extractError(value: unknown): string {
  const suspended = accountSuspendedMessage(value)
  if (suspended) return suspended
  const deviceKey = deviceKeyRefusalMessage(value)
  if (deviceKey) return deviceKey
  const fields = typeof value === "object" && value !== null ? value : {}
  const code = "code" in fields ? str(fields.code) : undefined
  const message = "message" in fields ? str(fields.message) : undefined
  return renderTurnRefusal({ code: code ?? "", message })
}

function signInNoticeFields(notice: SignInNotice): { loginNotice?: string; loginError?: string } {
  const text = signInNoticeText(notice)
  return notice.code === "password_change_required"
    ? { loginNotice: text, loginError: undefined }
    : { loginNotice: undefined, loginError: text }
}
