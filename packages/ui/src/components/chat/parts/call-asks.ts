import type { ApprovalRequest, QuestionPrompt } from "@ellmgate-ai/sdk"
import { type Accessor, createEffect, createMemo, createSignal, onCleanup } from "solid-js"

export const ASK_REVEAL_MS = 50

type Ask = { readonly toolCall?: { readonly callId: string } }

export type CallAsks = {
  readonly approval: Accessor<ApprovalRequest | undefined>
  readonly question: Accessor<QuestionPrompt | undefined>
  readonly showApproval: Accessor<boolean>
  readonly showQuestion: Accessor<boolean>
  readonly everAsked: Accessor<boolean>
}

export function frontAskFor<T extends Ask>(queue: readonly T[] | undefined, callId: string): T | undefined {
  const [front] = queue ?? []
  return front?.toolCall?.callId === callId ? front : undefined
}

function revealAfterDelay(present: Accessor<boolean>): Accessor<boolean> {
  const [revealed, setRevealed] = createSignal(false)
  createEffect(() => {
    if (!present()) {
      setRevealed(false)
      return
    }
    const timer = setTimeout(() => setRevealed(true), ASK_REVEAL_MS)
    onCleanup(() => clearTimeout(timer))
  })
  return revealed
}

function latch(condition: Accessor<boolean>): Accessor<boolean> {
  const [held, setHeld] = createSignal(false)
  createEffect(() => {
    if (condition()) setHeld(true)
  })
  return held
}

export function trackCallAsks(input: {
  readonly callId: Accessor<string>
  readonly approvals: Accessor<readonly ApprovalRequest[] | undefined>
  readonly questions: Accessor<readonly QuestionPrompt[] | undefined>
}): CallAsks {
  const approval = createMemo(() => frontAskFor(input.approvals(), input.callId()))
  const question = createMemo(() => frontAskFor(input.questions(), input.callId()))
  const asked = () => approval() !== undefined || question() !== undefined
  return {
    approval,
    question,
    showApproval: revealAfterDelay(() => approval() !== undefined),
    showQuestion: revealAfterDelay(() => question() !== undefined),
    everAsked: latch(asked),
  }
}
