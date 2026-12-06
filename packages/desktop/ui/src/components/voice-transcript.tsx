import { Component, For, Show, createEffect, onCleanup } from "solid-js"

export type VoiceTranscriptEntry = {
  readonly id: string
  readonly role: "user" | "assistant"
  readonly text: string
  readonly timestamp: number
}

type VoiceTranscriptProps = {
  entries: readonly VoiceTranscriptEntry[]
  pendingText?: string
  interimText?: string
}

export const VoiceTranscript: Component<VoiceTranscriptProps> = (props) => {
  let scrollRef: HTMLDivElement | undefined
  let bottomRef: HTMLDivElement | undefined

  createEffect(() => {
    const _len = props.entries.length
    const _pending = props.pendingText
    const frame = requestAnimationFrame(() => {
      bottomRef?.scrollIntoView({ behavior: "smooth", block: "end" })
    })
    onCleanup(() => cancelAnimationFrame(frame))
  })

  return (
    <div
      ref={scrollRef}
      class="flex min-h-0 w-full flex-col gap-2 overflow-y-auto overscroll-contain"
      role="log"
      aria-label="Voice conversation"
    >
      <Show
        when={props.entries.length > 0 || props.pendingText}
        fallback={<p class="py-3 text-center type-body-sm text-muted-foreground">Start speaking to begin</p>}
      >
        <For each={props.entries}>
          {(entry) => (
            <div
              class="flex"
              classList={{
                "justify-end": entry.role === "user",
                "justify-start": entry.role === "assistant",
              }}
            >
              <div
                class="max-w-[85%] rounded-xl px-3 py-2 type-body-sm"
                classList={{
                  "bg-primary/15 text-foreground": entry.role === "user",
                  "bg-inset text-foreground": entry.role === "assistant",
                }}
              >
                {entry.text}
              </div>
            </div>
          )}
        </For>

        <Show when={props.pendingText}>
          <div class="flex justify-end">
            <div class="max-w-[85%] rounded-xl bg-primary/10 px-3 py-2 type-body-sm text-muted-foreground">
              {props.pendingText}
              <Show when={props.interimText}>
                {" "}
                <span class="text-muted-foreground/60">{props.interimText}</span>
              </Show>
            </div>
          </div>
        </Show>
      </Show>
      <div ref={bottomRef} />
    </div>
  )
}
