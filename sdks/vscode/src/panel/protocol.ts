import { z } from "zod"
import {
  zBackgroundProcess,
  zBlockId,
  zDeviceReport,
  zEngineEventName,
  zEventFrame,
  zExecutionStatus,
  zListMessagesResponse,
  zMessageId,
  zPlanItem,
  zPolicyHold,
  zQuestionId,
  zQuestionPrompt,
  zQuestionResponse,
  zSessionId,
} from "@ellmgate-ai/sdk/engine-zod"
import { ATTACHMENT_LIMITS, PromptAttachment } from "./attachment-rules"
import { HARNESS_FAILURE_CODES, HarnessHostMessages, harnessWebviewMessages } from "./protocol-harness"

export { PromptAttachment }

const MAX_DROPPED_URIS = 20

export const MAX_DEVICE_REPORTS = 8

export const MAX_BACKGROUND_PROCESSES = 32

export const AgentMode = z.enum(["community", "enterprise"])
export type AgentMode = z.infer<typeof AgentMode>

export const ContextRef = z.object({
  path: z.string().min(1),
  startLine: z.number().int().positive().optional(),
  endLine: z.number().int().positive().optional(),
})
export type ContextRef = z.infer<typeof ContextRef>

export const PolicyChoice = z.enum(["retry", "continue"])
export type PolicyChoice = z.infer<typeof PolicyChoice>

export const PermissionReply = z.enum(["allow_once", "allow_always", "deny"])
export type PermissionReply = z.infer<typeof PermissionReply>

const NO_NULL_BYTE = /^[^\u0000]*$/
export const SIGN_IN_LIMITS = { email: 320, password: 1024, passwordRule: 512 } as const
export const SignInEmail = z.string().trim().min(3).max(SIGN_IN_LIMITS.email).email()
export const SignInSecret = z.string().min(1).max(SIGN_IN_LIMITS.password).regex(NO_NULL_BYTE)

export const SignInMethod = z.enum(["password", "browser"])
export type SignInMethod = z.infer<typeof SignInMethod>

export const SignInStep = z.enum(["credentials", "password_change"])
export type SignInStep = z.infer<typeof SignInStep>

export const BootAction = z.enum(["retry", "enrolmentStatus", "showLog"])
export type BootAction = z.infer<typeof BootAction>

export const BootStage = z.enum(["starting_engine", "reading_settings"])
export type BootStage = z.infer<typeof BootStage>

export const BOOT_PROBLEM_LIMITS = { title: 500, line: 500, lines: 8, detail: 4096, actions: 5 } as const

export const BootProblem = z.object({
  title: z.string().min(1).max(BOOT_PROBLEM_LIMITS.title),
  lines: z.array(z.string().min(1).max(BOOT_PROBLEM_LIMITS.line)).max(BOOT_PROBLEM_LIMITS.lines),
  detail: z.string().min(1).max(BOOT_PROBLEM_LIMITS.detail).optional(),
  actions: z.array(BootAction).max(BOOT_PROBLEM_LIMITS.actions),
})
export type BootProblem = z.infer<typeof BootProblem>

export const SignInNotice = z.discriminatedUnion("code", [
  z.object({ code: z.literal("invalid_credentials") }),
  z.object({ code: z.literal("session_expired") }),
  z.object({ code: z.literal("temporary_password_expired") }),
  z.object({ code: z.literal("rate_limited"), retryAfterSeconds: z.number().int().min(0).max(3600) }),
  z.object({ code: z.literal("not_available") }),
  z.object({ code: z.literal("refused") }),
  z.object({ code: z.literal("insecure") }),
  z.object({ code: z.literal("invalid_reply") }),
  z.object({ code: z.literal("unavailable") }),
  z.object({ code: z.literal("password_change_required") }),
  z.object({
    code: z.literal("invalid_new_password"),
    rule: z.string().min(1).max(SIGN_IN_LIMITS.passwordRule),
  }),
])
export type SignInNotice = z.infer<typeof SignInNotice>

export type SessionPlanItem = z.infer<typeof zPlanItem>
export type PendingQuestion = z.infer<typeof zQuestionPrompt>

export const WebviewToHostMessage = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("session.change.open"),
    sessionId: zSessionId,
    messageId: zMessageId,
    blockId: zBlockId,
    fileIndex: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal("session.question.reply"),
    sessionId: zSessionId,
    questionId: zQuestionId,
    answers: zQuestionResponse.shape.answers.optional(),
  }),
  z.object({ type: z.literal("webviewReady") }),
  z.object({
    type: z.literal("submitPrompt"),
    text: z.string(),
    context: z.array(ContextRef).default([]),
    agent: z.string().min(1).optional(),
    attachments: z.array(PromptAttachment).max(ATTACHMENT_LIMITS.count).default([]),
  }),
  z.object({ type: z.literal("pickAttachments"), agent: z.string().min(1).optional() }),
  z.object({
    type: z.literal("attachUris"),
    uris: z.array(z.string().min(1).max(4096)).min(1).max(MAX_DROPPED_URIS),
    agent: z.string().min(1).optional(),
  }),
  z.object({
    type: z.literal("submitShell"),
    command: z.string().min(1),
    agent: z.string().min(1).optional(),
  }),
  z.object({ type: z.literal("abort") }),
  z.object({ type: z.literal("newSession") }),
  z.object({ type: z.literal("selectSession"), sessionId: z.string().min(1) }),
  z.object({
    type: z.literal("permissionReply"),
    requestId: z.string().min(1),
    reply: PermissionReply,
    message: z.string().optional(),
  }),
  z.object({ type: z.literal("openFile"), path: z.string().min(1) }),
  z.object({ type: z.literal("requestSelectionContext") }),
  z.object({ type: z.literal("signIn") }),
  z.object({ type: z.literal("signIn.password"), email: SignInEmail, password: SignInSecret }),
  z.object({ type: z.literal("signIn.newPassword"), password: SignInSecret }),
  z.object({ type: z.literal("boot.action"), action: BootAction }),
  z.object({
    type: z.literal("policy.choose"),
    choice: PolicyChoice,
    acknowledgeHold: z.boolean(),
    agent: z.string().min(1).optional(),
  }),
  z.object({ type: z.literal("backgroundProcess.stop"), processId: z.string().min(1).max(64) }),
  ...harnessWebviewMessages(ContextRef),
])
export type WebviewToHostMessage = z.infer<typeof WebviewToHostMessage>

export const EngineFrame = zEventFrame
export type EngineFrame = z.infer<typeof zEventFrame>

export const UserSummary = z.object({ email: z.string().optional(), name: z.string().optional() })
export type UserSummary = z.infer<typeof UserSummary>

export const SessionSummary = z.object({
  id: z.string().min(1),
  title: z.string(),
  updated: z.iso.datetime().optional(),
})
export type SessionSummary = z.infer<typeof SessionSummary>

export const AgentColor = z.string().regex(/^#[0-9a-fA-F]{6}$/)
export type AgentColor = z.infer<typeof AgentColor>

export function agentColorOf(value: unknown): AgentColor | undefined {
  const parsed = AgentColor.safeParse(value)
  return parsed.success ? parsed.data : undefined
}

export const AgentSummary = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  color: AgentColor.optional(),
  isDefault: z.boolean().optional(),
  fileInput: z.object({ image: z.boolean(), pdf: z.boolean() }).optional(),
  improvementOffered: z.literal(true).optional(),
})
export type AgentSummary = z.infer<typeof AgentSummary>

export const PanelFailureCode = z.enum([
  "not_configured",
  "license_inactive",
  "session_expired",
  "session_load_failed",
  "agent_start_failed",
  "request_failed",
  "compaction_unavailable",
  "policy_hold_acknowledge_failed",
  ...HARNESS_FAILURE_CODES,
])
export type PanelFailureCode = z.infer<typeof PanelFailureCode>

export const SignInFailureCode = z.enum(["sign_in_incomplete"])
export type SignInFailureCode = z.infer<typeof SignInFailureCode>

export const ConnectionReasonCode = z.enum([
  "agent_start_failed",
  "agent_restart_failed",
  "event_stream_interrupted",
  "session_expired",
])
export type ConnectionReasonCode = z.infer<typeof ConnectionReasonCode>

export const LicenseBlockedCode = z.enum([
  "license_not_activated",
  "license_expired",
  "license_suspended",
  "license_revoked",
])
export type LicenseBlockedCode = z.infer<typeof LicenseBlockedCode>

export const HostToWebviewMessage = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("panel.initialised"),
    mode: AgentMode,
    licenseBlocked: z.boolean(),
    blockedReason: LicenseBlockedCode.optional(),
    user: UserSummary.optional(),
    sessionId: z.string().optional(),
  }),
  z.object({
    type: z.literal("connection.status.changed"),
    state: z.enum(["starting", "ready", "restarting", "failed"]),
    code: ConnectionReasonCode.optional(),
  }),
  z.object({
    type: z.literal("session.list.changed"),
    sessions: z.array(SessionSummary),
    activeId: z.string().optional(),
  }),
  z.object({ type: z.literal("agent.list.changed"), agents: z.array(AgentSummary) }),
  z.object({ type: z.literal("device_reports.changed"), reports: z.array(zDeviceReport).max(MAX_DEVICE_REPORTS) }),
  z.object({
    type: z.literal("session.loaded"),
    messages: zListMessagesResponse.shape.data,
    activeId: z.string().optional(),
  }),
  z.object({ type: z.literal("session.reset") }),
  z.object({
    type: z.literal("session.work.loaded"),
    sessionId: zSessionId,
    questions: z.array(zQuestionPrompt).optional(),
    plan: z.array(zPlanItem).optional(),
  }),
  z.object({
    type: z.literal("session.question.reply.finished"),
    sessionId: zSessionId,
    questionId: zQuestionId,
    success: z.boolean(),
  }),
  z.object({ type: z.literal("engine.event.received"), frame: EngineFrame }),
  z.object({ type: z.literal("context.added"), context: ContextRef }),
  z.object({
    type: z.literal("attachments.added"),
    attachments: z.array(PromptAttachment).min(1).max(ATTACHMENT_LIMITS.count),
  }),
  z.object({ type: z.literal("attachments.refused"), message: z.string().min(1).max(500) }),
  z.object({
    type: z.literal("license.changed"),
    licenseBlocked: z.boolean(),
    blockedReason: LicenseBlockedCode.optional(),
  }),
  z.object({ type: z.literal("sign_in.required"), method: SignInMethod }),
  z.object({ type: z.literal("sign_in.step"), step: SignInStep, notice: SignInNotice }),
  z.object({ type: z.literal("sign_in.started") }),
  z.object({ type: z.literal("sign_in.completed") }),
  z.object({ type: z.literal("sign_in.failed"), code: SignInFailureCode }),
  z.object({ type: z.literal("boot.progress"), stage: BootStage }),
  z.object({ type: z.literal("boot.problem"), problem: BootProblem }),
  z.object({
    type: z.literal("panel.operation.failed"),
    code: PanelFailureCode,
    sessionId: z.string().min(1).optional(),
  }),
  z.object({ type: z.literal("policy.hold.changed"), sessionId: z.string().min(1), hold: zPolicyHold.nullable() }),
  z.object({
    type: z.literal("background_processes.changed"),
    sessionId: z.string().min(1),
    processes: z.array(zBackgroundProcess).max(MAX_BACKGROUND_PROCESSES),
  }),
  z.object({ type: z.literal("engine.update_required") }),
  z.object({ type: z.literal("execution.changed"), execution: zExecutionStatus.nullable() }),
  ...HarnessHostMessages,
])
export type HostToWebviewMessage = z.infer<typeof HostToWebviewMessage>

export function parseHostMessage(value: unknown): HostToWebviewMessage | undefined {
  const result = HostToWebviewMessage.safeParse(value)
  return result.success ? result.data : undefined
}

export function parseWebviewMessage(value: unknown): WebviewToHostMessage | undefined {
  const result = WebviewToHostMessage.safeParse(value)
  return result.success ? result.data : undefined
}
