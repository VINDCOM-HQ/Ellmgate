import { type MessageBlock, type ModelRef, type SessionMessage, timestampOf } from "@ellmgate-ai/sdk"
import { locateById } from "../workspace/store/sorted-slot"
import { byOrder } from "../workspace/store/utils"

export type OptimisticStore = {
  message: Record<string, SessionMessage[] | undefined>
  block: Record<string, MessageBlock[] | undefined>
}

export type OptimisticAddInput = {
  sessionId: string
  message: SessionMessage
  blocks: MessageBlock[]
}

export type OptimisticRemoveInput = {
  sessionId: string
  messageId: string
}

export function sortedBlocks(blocks: readonly (MessageBlock | null | undefined)[]) {
  return blocks.filter((block): block is MessageBlock => !!block?.id).sort(byOrder)
}

function nextOrder(list: readonly SessionMessage[]) {
  return list.reduce((highest, message) => Math.max(highest, message.order), -1) + 1
}

export function applyOptimisticAdd(draft: OptimisticStore, input: OptimisticAddInput) {
  const list = draft.message[input.sessionId]
  if (!list) draft.message[input.sessionId] = [{ ...input.message, order: 0 }]
  else {
    const hit = locateById(list, input.message.id)
    if (hit.found) list.splice(hit.index, 1, { ...input.message, order: list[hit.index]?.order ?? 0 })
    else list.push({ ...input.message, order: nextOrder(list) })
  }
  draft.block[input.message.id] = sortedBlocks(input.blocks)
}

export function applyOptimisticRemove(draft: OptimisticStore, input: OptimisticRemoveInput) {
  const list = draft.message[input.sessionId]
  const hit = list ? locateById(list, input.messageId) : undefined
  if (list && hit?.found) list.splice(hit.index, 1)
  delete draft.block[input.messageId]
}

export function userMessageDraft(input: {
  sessionId: string
  messageId: string
  agent: string
  model: ModelRef
  now?: number
}): SessionMessage {
  return {
    id: input.messageId,
    sessionId: input.sessionId,
    role: "user",
    order: 0,
    createdAt: timestampOf(input.now ?? Date.now()),
    agent: input.agent,
    model: input.model,
  }
}
