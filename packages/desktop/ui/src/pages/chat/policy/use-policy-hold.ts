import { createMemo, createSignal } from "solid-js"
import {
  idempotencyKey,
  type AgentSession,
  type EngineApi,
  type ExecutionStatus,
  type PromptMessage,
} from "@ellmgate-ai/sdk"
import { Eid } from "@ellmgate-ai/util/eid"
import {
  pendingHold,
  policyChoicePrompt,
  retryOffered,
  type PolicyChoice,
  type RefusalClass,
} from "@/context/policy/policy-outcome"
import type { PolicySignals } from "@/context/policy/policy-signals"

type HoldClient = Pick<EngineApi, "acknowledgePolicyHold" | "startTurn">

const chosenModel = (prompt: PromptMessage | undefined) =>
  prompt?.model.providerId && prompt.model.modelId ? prompt.model : undefined

export function createPolicyHold(input: {
  sessionId: () => string | undefined
  session: () => AgentSession | undefined
  client: () => HoldClient
  signals: PolicySignals
  clearStoredHold: (sessionId: string) => void
  latestPrompt: () => PromptMessage | undefined
  execution: () => ExecutionStatus | undefined
  onFailed: () => void
  onAcknowledgeFailed: () => void
}) {
  const [busy, setBusy] = createSignal(false)

  const hold = createMemo(() =>
    pendingHold(input.session()?.policyHold, input.signals.heldByRefusal(input.sessionId())),
  )

  const offersRetry = (action: RefusalClass | undefined) => retryOffered(action, input.execution())

  const acknowledged = async (sessionId: string) => {
    try {
      await input.client().acknowledgePolicyHold({ sessionId })
      input.signals.clearHeldByRefusal(sessionId)
      input.clearStoredHold(sessionId)
      return true
    } catch {
      input.onAcknowledgeFailed()
      return false
    }
  }

  const send = async (sessionId: string, text: string) => {
    const prompt = input.latestPrompt()
    try {
      await input.client().startTurn({
        "Idempotency-Key": idempotencyKey(),
        sessionId,
        sendMessageRequest: {
          messageId: Eid.mint("message"),
          agent: prompt?.agent,
          model: chosenModel(prompt),
          variant: prompt?.variant,
          blocks: [{ id: Eid.mint("block"), type: "text", text }],
        },
      })
    } catch {
      input.onFailed()
    }
  }

  const blockedAction = () => hold()?.action ?? input.session()?.policyHold?.class

  const choose = async (choice: PolicyChoice) => {
    const sessionId = input.sessionId()
    if (!sessionId || busy()) return
    if (choice === "retry" && !offersRetry(blockedAction())) return
    setBusy(true)
    try {
      if (hold() && !(await acknowledged(sessionId))) return
      await send(sessionId, policyChoicePrompt(choice))
    } finally {
      setBusy(false)
    }
  }

  return {
    hold,
    busy,
    retryOffered: offersRetry,
    choose,
  }
}
