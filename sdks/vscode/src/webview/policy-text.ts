import type { z } from "zod"
import type { zExecutionStatus } from "@ellmgate-ai/sdk/engine-zod"
import type { TurnPolicyStop } from "./transcript-map"

export type ExecutionStatus = z.infer<typeof zExecutionStatus>

const ACTIONS: ReadonlyMap<string, string> = new Map(
  Object.entries({
    file_delete: "deleting files",
    file_write: "changing files",
    file_permission: "changing file permissions",
    file_read: "reading these files",
    network_outbound: "network access",
    network_listen: "listening on the network",
    process_control: "stopping processes",
    package_install: "installing packages",
    system_admin: "system administration",
    privilege_escalation: "running with raised privileges",
    arbitrary_code: "running inline code",
    container_exec: "running containers",
    git_destructive: "destructive git operations",
    destructive_io: "destructive disk operations",
    disk_write_bulk: "bulk disk writes",
    opaque: "running programs or scripts whose effect cannot be checked",
    read_only: "anything other than reading",
    no_shell: "running commands",
    command: "running this command",
    tool: "using this tool",
    elevated_execution: "running commands or using files with administrator rights",
  }),
)

const UNKNOWN_ACTION = "an action"

export const HOLD_TITLE = "Paused by your organisation's policy"
export const HOLD_RETRY = "Retry"
export const HOLD_CONTINUE = "Continue without it"
export const HOLD_CHOICES_LABEL = "How to go on"
export const HOLD_SEND_BLOCKED =
  "This chat is paused. Choose Retry or Continue without it before you send anything else."
export const ELEVATED_TITLE = "Running with administrator rights"
export const UPDATE_REQUIRED_TITLE = "Update needed"
export const UPDATE_REQUIRED_TEXT =
  "Your organisation's policy needs a newer version of Ellmgate. Ask your IT team to update it."
export const BACKGROUND_TITLE = "Background processes"
export const BACKGROUND_STOP = "Stop"
export const BACKGROUND_STOP_CONFIRM = "Stop process"
export const BACKGROUND_STOP_CANCEL = "Cancel"

export function actionText(action: string | undefined): string {
  return (action === undefined ? undefined : ACTIONS.get(action)) ?? UNKNOWN_ACTION
}

export function blockNoticeText(stop: TurnPolicyStop): string {
  const action = actionText(stop.action)
  return stop.reason === "policy_blocked"
    ? `Your organisation's policy blocked ${action}. The agent stopped so you can review.`
    : `Your organisation's policy blocked ${action} again, so the agent stopped.`
}

export function holdText(action: string | undefined): string {
  return `Your organisation's policy blocked ${actionText(action)} several times in this chat, so the chat is paused. Choose how to go on before you send another message.`
}

const ELEVATED_REFUSE_TEXT =
  "Ellmgate is running with administrator rights, so your organisation has turned off commands and local files. Close Ellmgate and start it as a normal user. If this machine must run elevated, ask your administrator to allow it for this device."
const ELEVATED_APPROVE_TEXT =
  "Ellmgate is running with administrator rights. Your organisation allows commands and local files with approval, so every tool call asks you first."
const ELEVATED_ALLOW_TEXT =
  "Ellmgate is running with administrator rights. Your organisation allows commands and local files to run with those rights."

export function elevatedText(effective: ExecutionStatus["effective"]): string {
  switch (effective) {
    case "refuse":
      return ELEVATED_REFUSE_TEXT
    case "approve":
      return ELEVATED_APPROVE_TEXT
    case "allow":
      return ELEVATED_ALLOW_TEXT
  }
}

export function stopQuestion(description: string): string {
  return `Stop "${description}"? Anything it is doing will end.`
}

export function startedText(startedAt: string): string {
  const instant = new Date(startedAt)
  if (Number.isNaN(instant.getTime())) return ""
  return `Started ${instant.toLocaleTimeString(undefined, { timeStyle: "short" })}`
}
