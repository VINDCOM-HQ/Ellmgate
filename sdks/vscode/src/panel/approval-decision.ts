import { EngineRefusalError } from "./engine-v1"
import type { PermissionReply } from "./protocol"

export const ALLOW_ALWAYS_NOT_PERMITTED = "allow_always_not_permitted"
export const SESSION_APPROVAL_REFUSED =
  "Your administrator requires approval every time for this action, so it was allowed once. You will be asked again next time."

export type DecisionChoice = { readonly reply: PermissionReply; readonly message?: string }

export type DecisionPorts = {
  readonly send: (choice: DecisionChoice) => Promise<void>
  readonly inform: (message: string) => void
  readonly fail: (message: string) => void
}

function isSessionApprovalRefused(error: unknown): boolean {
  return error instanceof EngineRefusalError && error.code === ALLOW_ALWAYS_NOT_PERMITTED
}

export async function sendDecision(choice: DecisionChoice, ports: DecisionPorts): Promise<void> {
  try {
    await ports.send(choice)
  } catch (error) {
    if (choice.reply === "allow_always" && isSessionApprovalRefused(error)) {
      ports.inform(SESSION_APPROVAL_REFUSED)
      await sendDecision({ reply: "allow_once" }, ports)
      return
    }
    ports.fail(`Ellmgate could not send your decision: ${error instanceof Error ? error.message : "request failed"}`)
  }
}
