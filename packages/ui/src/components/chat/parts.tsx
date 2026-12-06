import type { MessageBlock, ReplyMessage } from "@ellmgate-ai/sdk"
import { createMemo, For, Match, Switch } from "solid-js"
import { Dynamic } from "solid-js/web"
import { type MessageViewProps, blockViewFor, type BlockViewProps } from "./parts/renderers"
import { same } from "./parts/shared"
import { UserMessageView } from "./parts/user-message"
import "./parts/text-parts"
import "./parts/tool-part"
import "./parts/tools-lookup"
import "./parts/tools-task"
import "./parts/tools-files"
import "./parts/tools-misc"

export type { MessageViewProps, BlockViewProps }

const HIDDEN_TOOLS = new Set(["todoread"])

const isShown = (block: MessageBlock) => !(block.type === "tool_call" && HIDDEN_TOOLS.has(block.toolName))

function ReplyBlocks(props: { message: ReplyMessage; blocks: MessageBlock[] }) {
  const shown = createMemo(() => props.blocks.filter(isShown), [], { equals: same })
  return <For each={shown()}>{(block) => <BlockBody block={block} message={props.message} />}</For>
}

export function MessageBody(props: MessageViewProps) {
  const reply = () => (props.message.role === "assistant" ? props.message : undefined)
  const prompt = () => (props.message.role === "user" ? props.message : undefined)
  return (
    <Switch>
      <Match when={reply()}>{(message) => <ReplyBlocks message={message()} blocks={props.blocks} />}</Match>
      <Match when={prompt()}>{(message) => <UserMessageView message={message()} blocks={props.blocks} />}</Match>
    </Switch>
  )
}

export function BlockBody(props: BlockViewProps) {
  const renderer = createMemo(() => blockViewFor(props.block.type))
  return (
    <Dynamic
      component={renderer()}
      block={props.block}
      message={props.message}
      summaryOnly={props.summaryOnly}
      startOpen={props.startOpen}
    />
  )
}
