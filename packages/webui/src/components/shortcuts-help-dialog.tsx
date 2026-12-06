import { For } from "solid-js"

export function ShortcutsHelpDialog(props: { onClose: () => void }) {
  return (
    <div
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Keyboard shortcuts"
      onClick={() => props.onClose()}
    >
      <div
        class="w-full max-w-sm rounded-xl border border-border bg-[var(--webui-composer-bg)] p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div class="mb-3 flex items-center justify-between">
          <h2 class="type-label text-foreground">Keyboard shortcuts</h2>
          <button
            type="button"
            class="rounded-md px-2 py-1 type-body-sm text-subtle-foreground hover:text-foreground"
            aria-label="Close"
            onClick={() => props.onClose()}
          >
            Esc
          </button>
        </div>
        <ul class="flex flex-col gap-2 type-body-sm text-foreground">
          <For
            each={[
              { keys: "⌘/Ctrl + Shift + O", label: "New chat" },
              { keys: "⌘/Ctrl + B", label: "Toggle sidebar" },
              { keys: "?", label: "Show this help" },
              { keys: "Esc", label: "Close menus / dialogs" },
            ]}
          >
            {(row) => (
              <li class="flex items-center justify-between gap-4">
                <span class="text-muted-foreground">{row.label}</span>
                <kbd class="rounded border border-border bg-[color:var(--webui-hover-medium)] px-1.5 py-0.5 text-11-regular text-foreground">
                  {row.keys}
                </kbd>
              </li>
            )}
          </For>
        </ul>
      </div>
    </div>
  )
}
