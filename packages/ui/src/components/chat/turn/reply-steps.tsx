import type { MessageBlock, ReplyMessage } from "@ellmgate-ai/sdk"
import { createMemo, Index, Show } from "solid-js"
import { useSessionData } from "../../../providers/session-data"
import { useKitStrings } from "../../../providers/kit-strings"
import { ToolCard } from "../tool-card"
import { MessageBody, BlockBody } from "../parts"
import { type CallRef, isText, splitReasoning, visibleTurnBlocks } from "./turn-model"

const NO_BLOCKS: MessageBlock[] = []

export type ReplyStepsProps = {
  reply: ReplyMessage
  liftedTextId?: string
  settled: boolean
  pendingCalls: () => readonly CallRef[]
}

export function ReplySteps(props: ReplyStepsProps) {
  const strings = useKitStrings()
  const session = useSessionData()
  const replyBlocks = createMemo(() => session.store.block[props.reply.id] ?? NO_BLOCKS)
  const liftedHere = () => {
    const lifted = props.liftedTextId
    if (!lifted) return undefined
    return replyBlocks().findLast(isText)?.id === lifted ? lifted : undefined
  }
  const steps = createMemo(() => {
    const shown = visibleTurnBlocks(replyBlocks(), {
      hideBlockId: liftedHere(),
      messageId: props.reply.id,
      hiddenCalls: props.pendingCalls(),
    })
    return splitReasoning(shown, props.settled)
  })

  return (
    <Index each={steps()}>
      {(step) => (
        <Show when={step().reasoning} fallback={<MessageBody message={props.reply} blocks={step().blocks} />}>
          {(thought) => (
            <div data-component="call-frame">
              <ToolCard glyph="brain" heading={{ label: strings.t("kit.progress.thinking") }}>
                <BlockBody block={thought()} message={props.reply} />
              </ToolCard>
            </div>
          )}
        </Show>
      )}
    </Index>
  )
}
