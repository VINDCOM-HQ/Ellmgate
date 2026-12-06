import type {
  AgentSession,
  ApprovalDecision,
  ApprovalRequest,
  FileChange,
  MessageBlock,
  QuestionPrompt,
  SessionActivity,
  SessionMessage,
} from "@ellmgate-ai/sdk"
import type { PreloadMultiFileDiffResult } from "@pierre/diffs/ssr"
import { defineScopedContext } from "./scoped-context"

type PerSession<T> = { [sessionId: string]: T }

export type SessionStore = {
  session: AgentSession[]
  session_status: PerSession<SessionActivity>
  session_diff: PerSession<FileChange[]>
  session_diff_preload?: PerSession<PreloadMultiFileDiffResult<undefined>[]>
  permission?: PerSession<ApprovalRequest[]>
  question?: PerSession<QuestionPrompt[]>
  message: PerSession<SessionMessage[]>
  block: { [messageId: string]: MessageBlock[] }
}

type Handler<I> = (input: I) => void

export type ApprovalReply = {
  sessionId: string
  approvalId: string
  decision: ApprovalDecision["decision"]
  message?: string
}
export type QuestionAnswerSet = { questionId: string; answers: string[][] }

export type SessionDataProps = {
  store: SessionStore
  directory: string
  onApprovalReply?: Handler<ApprovalReply>
  onQuestionAnswer?: Handler<QuestionAnswerSet>
  onQuestionDismiss?: Handler<Pick<QuestionAnswerSet, "questionId">>
  onOpenSession?: Handler<string>
  onOpenFile?: Handler<string>
}

function readSessionData(props: SessionDataProps) {
  return {
    get store() {
      return props.store
    },
    get directory() {
      return props.directory
    },
    get respondToPermission() {
      return props.onApprovalReply
    },
    get replyToQuestion() {
      return props.onQuestionAnswer
    },
    get rejectQuestion() {
      return props.onQuestionDismiss
    },
    get navigateToSession() {
      return props.onOpenSession
    },
    get openFile() {
      return props.onOpenFile
    },
  }
}

const sessionData = defineScopedContext({ label: "Session data", build: readSessionData })

export const SessionDataProvider = sessionData.Provider
export const useSessionData = sessionData.use
export const useSessionDataMaybe = sessionData.useMaybe
