import { EngineRefusalError } from "./engine-v1"
import type { PermissionReply } from "./protocol"

export const ALLOW_ALWAYS_NOT_PERMITTED = "allow_always_not_permitted"

export type DecisionChoice = { readonly reply: PermissionReply; readonly message?: string }

export type DecisionPorts = {
  readonly send: (choice: DecisionChoice) => Promise<void>
  readonly reprompt: () => Promise<DecisionChoice>
  readonly fail: (message: string) => void
}

function isSessionApprovalRefused(error: unknown): boolean {
  return error instanceof EngineRefusalError && error.code === ALLOW_ALWAYS_NOT_PERMITTED
}

async function deliver(choice: DecisionChoice, ports: DecisionPorts, sessionOffered: boolean): Promise<void> {
  if (!sessionOffered && choice.reply === "allow_always") return
  try {
    await ports.send(choice)
  } catch (error) {
    if (sessionOffered && choice.reply === "allow_always" && isSessionApprovalRefused(error)) {
      await deliver(await ports.reprompt(), ports, false)
      return
    }
    ports.fail(`Ellmgate could not send your decision: ${error instanceof Error ? error.message : "request failed"}`)
  }
}

export function sendDecision(choice: DecisionChoice, ports: DecisionPorts): Promise<void> {
  return deliver(choice, ports, true)
}
