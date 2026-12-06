import { type JSX, Show, createEffect, createSignal, onCleanup, onMount } from "solid-js"

import { userMessageContentOverflows } from "@/utils/user-message-collapse"

type Props = {
  contentKey: string
  children: JSX.Element
}

export function CollapsibleUserMessageBubble(props: Props) {
  const [expanded, setExpanded] = createSignal(false)
  const [canExpand, setCanExpand] = createSignal(false)
  let contentRef: HTMLDivElement | undefined

  const updateCanExpand = () => {
    const el = contentRef
    if (!el) return
    setCanExpand(userMessageContentOverflows(el.scrollHeight, el.clientHeight, expanded()))
  }

  onMount(() => {
    const el = contentRef
    if (!el) return
    const observer = new ResizeObserver(() => {
      updateCanExpand()
    })
    observer.observe(el)
    updateCanExpand()
    onCleanup(() => observer.disconnect())
  })

  createEffect(() => {
    props.contentKey
    expanded()
    queueMicrotask(() => updateCanExpand())
  })

  const toggle = () => {
    if (!canExpand() && !expanded()) return
    setExpanded((value) => !value)
  }

  return (
    <div
      class="webui-user-message-bubble relative min-w-0 max-w-full rounded-[var(--webui-user-bubble-radius)] bg-[var(--webui-user-msg-bg)] type-body text-foreground shadow-sm"
      data-expanded={expanded() ? "" : undefined}
      data-can-expand={canExpand() ? "" : undefined}
    >
      <div
        ref={(el) => {
          contentRef = el
        }}
        class="webui-user-message-bubble__content min-w-0 break-words px-4 py-2.5"
      >
        {props.children}
      </div>
      <Show when={canExpand() || expanded()}>
        <button
          type="button"
          class="webui-user-message-bubble__toggle w-full border-t border-border/60 px-4 py-2 type-label-sm text-subtle-foreground transition-colors hover:bg-[color:var(--webui-hover-subtle)] hover:text-foreground"
          onClick={toggle}
        >
          {expanded() ? "Show less" : "Show more"}
        </button>
      </Show>
    </div>
  )
}
