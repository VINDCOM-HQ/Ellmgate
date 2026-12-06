import { For, Show } from "solid-js"

export type SlashMenuItem = {
  kind: "skill" | "command" | "plugin"
  name: string
  description?: string | null
  usage?: string
}

type Props = {
  items: SlashMenuItem[]
  activeIndex: number
  onSelect: (item: SlashMenuItem) => void
  onHover: (index: number) => void
}

export function SlashCommandMenu(props: Props) {
  return (
    <div
      class="webui-slash-menu absolute bottom-full left-0 z-30 mb-2 w-full max-w-md overflow-hidden rounded-xl border border-border bg-[var(--webui-composer-bg)] shadow-lg"
      role="listbox"
      aria-label="Slash commands and skills"
    >
      <ul class="max-h-72 overflow-y-auto py-1">
        <For each={props.items}>
          {(item, index) => (
            <li role="presentation">
              <button
                type="button"
                role="option"
                aria-selected={index() === props.activeIndex}
                class="flex w-full items-center gap-2 px-3 py-2 text-left text-13-regular"
                classList={{
                  "bg-white/10 text-foreground": index() === props.activeIndex,
                  "text-muted-foreground hover:bg-white/[0.06]": index() !== props.activeIndex,
                }}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => props.onHover(index())}
                onClick={() => props.onSelect(item)}
              >
                <span class="min-w-0 flex-1 truncate">
                  <span class="font-mono">
                    <span class="text-subtle-foreground">/</span>
                    {item.name}
                  </span>
                  <Show when={item.usage}>
                    <span class="ml-1 font-mono text-subtle-foreground">{item.usage}</span>
                  </Show>
                  <Show when={item.description}>
                    <span class="ml-2 type-body-sm text-subtle-foreground">{item.description}</span>
                  </Show>
                </span>
                <span class="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-subtle-foreground ring-1 ring-inset ring-border">
                  {item.kind}
                </span>
              </button>
            </li>
          )}
        </For>
      </ul>
    </div>
  )
}
