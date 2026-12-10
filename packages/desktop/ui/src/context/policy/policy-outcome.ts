import type { ExecutionStatus, MessageBlock, PolicyHold, SessionMessage } from "@ellmgate-ai/sdk"

export type RefusalClass = PolicyHold["class"]

export const POLICY_ACTION_KEYS = {
  file_delete: "policy.action.file_delete",
  file_write: "policy.action.file_write",
  file_permission: "policy.action.file_permission",
  file_read: "policy.action.file_read",
  network_outbound: "policy.action.network_outbound",
  network_listen: "policy.action.network_listen",
  process_control: "policy.action.process_control",
  package_install: "policy.action.package_install",
  system_admin: "policy.action.system_admin",
  privilege_escalation: "policy.action.privilege_escalation",
  arbitrary_code: "policy.action.arbitrary_code",
  container_exec: "policy.action.container_exec",
  git_destructive: "policy.action.git_destructive",
  destructive_io: "policy.action.destructive_io",
  disk_write_bulk: "policy.action.disk_write_bulk",
  opaque: "policy.action.opaque",
  read_only: "policy.action.read_only",
  no_shell: "policy.action.no_shell",
  command: "policy.action.command",
  tool: "policy.action.tool",
  elevated_execution: "policy.action.elevated_execution",
} as const satisfies Record<RefusalClass, string>

export type PolicyActionKey = (typeof POLICY_ACTION_KEYS)[RefusalClass] | "policy.action.unknown"

const isRefusalClass = (value: string): value is RefusalClass => Object.hasOwn(POLICY_ACTION_KEYS, value)

export function actionKey(value: string | undefined): PolicyActionKey {
  return value !== undefined && isRefusalClass(value) ? POLICY_ACTION_KEYS[value] : "policy.action.unknown"
}

export type PolicyStopReason = "policy_blocked" | "policy_block_limit"

export type PolicyStop = { readonly reason: PolicyStopReason; readonly action: RefusalClass | undefined }

const isPolicyStop = (value: string | undefined): value is PolicyStopReason =>
  value === "policy_blocked" || value === "policy_block_limit"

function organisationClass(block: MessageBlock): RefusalClass | undefined {
  if (block.type !== "tool_call" || block.progress.status !== "failed") return undefined
  if (block.progress.refusalSource !== "organisation") return undefined
  return block.progress.refusalClass
}

export function turnPolicyStop(input: {
  turnId: string
  messages: readonly SessionMessage[]
  blocksOf: (messageId: string) => readonly MessageBlock[] | undefined
}): PolicyStop | undefined {
  const replies = input.messages.filter((message) => message.role === "assistant" && message.parentId === input.turnId)
  const last = replies.at(-1)
  const reason = last?.role === "assistant" ? last.finishReason : undefined
  if (!isPolicyStop(reason)) return undefined
  const action = replies
    .flatMap((message) => [...(input.blocksOf(message.id) ?? [])])
    .map(organisationClass)
    .findLast((found): found is RefusalClass => found !== undefined)
  return { reason, action }
}

export type HoldView = { readonly action: RefusalClass | undefined }

export function pendingHold(hold: PolicyHold | undefined, refusedWithHold: boolean): HoldView | undefined {
  if (hold?.acknowledgementRequired) return { action: hold.class }
  return refusedWithHold ? { action: undefined } : undefined
}

const SHELL_PERMISSIONS: ReadonlySet<string> = new Set(["bash", "shell"])

export function approvalScopeKey(permission: string) {
  return SHELL_PERMISSIONS.has(permission) ? "approvals.session.scope.command" : "approvals.session.scope.action"
}

export const POLICY_RETRY_PROMPT = "Try that again."
export const POLICY_CONTINUE_PROMPT = "Continue without that action."

export type PolicyChoice = "retry" | "continue"

export function policyChoicePrompt(choice: PolicyChoice): string {
  return choice === "retry" ? POLICY_RETRY_PROMPT : POLICY_CONTINUE_PROMPT
}

export function engineRefusesElevated(execution: ExecutionStatus | undefined): boolean {
  return execution === undefined || (execution.elevated && execution.effective === "refuse")
}

export function retryOffered(action: RefusalClass | undefined, execution: ExecutionStatus | undefined): boolean {
  return action !== "elevated_execution" || !engineRefusesElevated(execution)
}

const ELEVATED_BODY_KEYS = {
  refuse: "policy.elevated.refuse",
  approve: "policy.elevated.approve",
  allow: "policy.elevated.allow",
} as const satisfies Record<ExecutionStatus["effective"], string>

export type ElevatedBanner = {
  readonly tone: "warning" | "info"
  readonly body: (typeof ELEVATED_BODY_KEYS)[ExecutionStatus["effective"]]
}

export function elevatedBanner(execution: ExecutionStatus | undefined): ElevatedBanner | undefined {
  if (!execution?.elevated) return undefined
  return {
    tone: execution.effective === "refuse" ? "warning" : "info",
    body: ELEVATED_BODY_KEYS[execution.effective],
  }
}
