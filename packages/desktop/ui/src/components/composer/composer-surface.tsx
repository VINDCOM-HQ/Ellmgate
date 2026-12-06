import { Show } from "solid-js"

export type ComposerSurfaceProps = {
  label: string
  shell: boolean
  empty: boolean
  bindScroller: (element: HTMLDivElement) => void
  bindEditor: (element: HTMLDivElement) => void
  onInput: () => void
  onPaste: (event: ClipboardEvent) => void
  onKeyDown: (event: KeyboardEvent) => void
  onComposing: (active: boolean) => void
}

const EDITOR_CLASS =
  "type-body w-full p-3 pr-12 whitespace-pre-wrap text-foreground select-text focus:outline-none [&_[data-type=agent]]:text-(--code-type) [&_[data-type=file]]:text-(--code-property)"

const HINT_CLASS =
  "type-body pointer-events-none absolute inset-x-0 top-0 truncate p-3 pr-12 whitespace-nowrap text-muted-foreground"

export function ComposerSurface(props: ComposerSurfaceProps) {
  return (
    <div class="relative max-h-[240px] overflow-y-auto" ref={props.bindScroller}>
      <div
        data-component="composer"
        ref={props.bindEditor}
        role="textbox"
        aria-multiline="true"
        aria-label={props.label}
        contenteditable="true"
        onInput={() => props.onInput()}
        onPaste={(event) => props.onPaste(event)}
        onCompositionStart={() => props.onComposing(true)}
        onCompositionEnd={() => props.onComposing(false)}
        onKeyDown={(event) => props.onKeyDown(event)}
        class={EDITOR_CLASS}
        classList={{ "font-mono!": props.shell }}
      />
      <Show when={props.empty}>
        <div class={HINT_CLASS}>{props.label}</div>
      </Show>
    </div>
  )
}
