import type { ReasoningBlock, TextBlock } from "@ellmgate-ai/sdk"
import { Show } from "solid-js"
import { useSessionData } from "../../../providers/session-data"
import { Markdown } from "../../files/markdown"
import { CopyTextButton } from "./copy-button"
import { defineBlockView } from "./renderers"
import { createThrottledValue, relativizeProjectPaths } from "./shared"

function TextBlockDisplay(props: { block: TextBlock }) {
  const data = useSessionData()
  const fullText = () => relativizeProjectPaths((props.block.text ?? "").trim(), data.directory)
  const shown = createThrottledValue(fullText)
  return (
    <Show when={shown()}>
      <div data-component="reply-text" data-chat-block={props.block.id}>
        <div data-slot="reply-text-body">
          <Markdown text={shown()} cacheKey={props.block.id} />
          <div data-slot="reply-text-copy">
            <CopyTextButton text={fullText} />
          </div>
        </div>
      </div>
    </Show>
  )
}

function ReasoningBlockDisplay(props: { block: ReasoningBlock }) {
  const shown = createThrottledValue(() => props.block.text.trim())
  return (
    <Show when={shown()}>
      <div data-component="thinking">
        <Markdown text={shown()} cacheKey={props.block.id} />
      </div>
    </Show>
  )
}

defineBlockView("text", (props) => (
  <Show when={props.block.type === "text" ? props.block : undefined}>
    {(block) => <TextBlockDisplay block={block()} />}
  </Show>
))

defineBlockView("reasoning", (props) => (
  <Show when={props.block.type === "reasoning" ? props.block : undefined}>
    {(block) => <ReasoningBlockDisplay block={block()} />}
  </Show>
))
