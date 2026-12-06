import { createEffect, createRoot } from "solid-js"
import {
  idempotencyKey,
  type EngineApi,
  type MessageBlock,
  type ModelRef,
  type SessionActivity,
  type SessionMessage,
} from "@ellmgate-ai/sdk"
import { Eid } from "@ellmgate-ai/util/eid"

type VoicePromptInput = {
  text: string
  sessionId: string
  client: Pick<EngineApi, "startTurn">
  model: ModelRef
  agent?: string
  variant?: string
  getStatus: () => SessionActivity | undefined
  getMessages: () => SessionMessage[] | undefined
  getBlocks: (messageId: string) => MessageBlock[] | undefined
  timeoutMs?: number
}

export async function sendVoicePrompt(input: VoicePromptInput): Promise<string> {
  const messageId = Eid.mint("message")
  const timeout = input.timeoutMs ?? 60_000

  await input.client.startTurn({
    "Idempotency-Key": idempotencyKey(),
    sessionId: input.sessionId,
    sendMessageRequest: {
      messageId,
      model: input.model,
      agent: input.agent,
      variant: input.variant,
      blocks: [{ id: Eid.mint("block"), type: "text", text: input.text }],
    },
  })

  return waitForReply({
    getStatus: input.getStatus,
    getMessages: input.getMessages,
    getBlocks: input.getBlocks,
    promptId: messageId,
    timeoutMs: timeout,
  })
}

export function replyAfter(
  messages: readonly SessionMessage[] | undefined,
  promptId: string,
  blocksOf: (messageId: string) => MessageBlock[] | undefined,
): string {
  if (!messages) return ""
  const after = messages.slice(messages.findIndex((message) => message.id === promptId) + 1)
  const reply = after.findLast((message) => message.role === "assistant")
  if (!reply || !messages.some((message) => message.id === promptId)) return ""
  return (blocksOf(reply.id) ?? [])
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("")
    .trim()
}

function waitForReply(opts: {
  getStatus: () => SessionActivity | undefined
  getMessages: () => SessionMessage[] | undefined
  getBlocks: (messageId: string) => MessageBlock[] | undefined
  promptId: string
  timeoutMs: number
}): Promise<string> {
  return new Promise((resolve) => {
    const state = { settled: false, seenBusy: false, dispose: undefined as (() => void) | undefined }
    const extract = () => replyAfter(opts.getMessages(), opts.promptId, opts.getBlocks)

    const settle = (reply: string) => {
      if (state.settled) return
      state.settled = true
      window.clearTimeout(timer)
      state.dispose?.()
      resolve(reply)
    }

    const timer = window.setTimeout(() => settle(extract()), opts.timeoutMs)

    createRoot((dispose) => {
      state.dispose = dispose
      createEffect(() => {
        if (state.settled) return
        const status = opts.getStatus()
        if (status?.status === "busy") {
          state.seenBusy = true
          return
        }
        if (state.seenBusy && status?.status === "idle") window.setTimeout(() => settle(extract()), 100)
      })
    })
  })
}
