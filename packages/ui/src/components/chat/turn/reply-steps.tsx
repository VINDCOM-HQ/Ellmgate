import type { MessageBlock, ReplyMessage } from "@ellmgate-ai/sdk"
import { createMemo } from "solid-js"
import { useSessionData } from "../../../providers/session-data"
import { MessageBody } from "../parts"
import { type CallRef, visibleTurnBlocks } from "./turn-model"

const NO_BLOCKS: MessageBlock[] = []

export type ReplyStepsProps = {
  reply: ReplyMessage
  liftedTextId?: string
  pendingCalls: () => readonly CallRef[]
}

export function ReplySteps(props: ReplyStepsProps) {
  const session = useSessionData()
  const blocks = createMemo(() => visibleTurnBlocks(session.store.block[props.reply.id] ?? NO_BLOCKS, {
    hideBlockId: props.liftedTextId,
    messageId: props.reply.id,
    hiddenCalls: props.pendingCalls(),
  }))
  return <MessageBody message={props.reply} blocks={blocks()} />
}
