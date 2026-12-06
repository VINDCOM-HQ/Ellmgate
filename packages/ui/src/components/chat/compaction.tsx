import { Show } from "solid-js"

export function CompactionBar(props: Readonly<{ active: boolean; tokens?: string }>) {
  return (
    <Show when={props.active}>
      <div data-slot="compaction-bar">
        <progress
          data-slot="compaction-bar-track"
          aria-label={props.tokens ? `Compacting: ${props.tokens}` : "Compacting conversation"}
        >
          <div data-slot="compaction-bar-fill" />
        </progress>
        <Show when={props.tokens}>
          <span data-slot="compaction-bar-tokens">{props.tokens}</span>
        </Show>
      </div>
    </Show>
  )
}

export function CompactionNotice(props: Readonly<{ visible: boolean; text: string }>) {
  return (
    <Show when={props.visible}>
      <div data-slot="compaction-notice" role="status">
        {props.text}
      </div>
    </Show>
  )
}
