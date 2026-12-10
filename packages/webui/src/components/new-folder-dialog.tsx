import { createSignal, onCleanup } from "solid-js"
import { Portal } from "solid-js/web"
import { folderNameFrom } from "@/components/session-folder-menu"

const buttonClass =
  "px-3 py-1.5 type-label-sm rounded-lg border border-border text-muted-foreground hover:bg-[color:var(--webui-hover-subtle)] disabled:opacity-50"
const primaryButtonClass =
  "px-3 py-1.5 type-label-sm rounded-lg bg-(--webui-button-primary) text-card hover:opacity-90 disabled:opacity-50"

export function NewFolderDialog(props: {
  onCreate: (name: string) => void
  onClose: () => void
  title?: string
  initialName?: string
  submitLabel?: string
}) {
  const [draft, setDraft] = createSignal(props.initialName ?? "")
  const name = () => folderNameFrom(draft())

  const submit = () => {
    const value = name()
    if (!value) return
    props.onCreate(value)
    props.onClose()
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault()
      props.onClose()
    }
  }
  document.addEventListener("keydown", onKeyDown)
  onCleanup(() => document.removeEventListener("keydown", onKeyDown))

  return (
    <Portal>
      <div
        class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        role="dialog"
        aria-modal="true"
        aria-labelledby="webui-new-folder-title"
        onClick={() => props.onClose()}
      >
        <form
          class="flex w-full max-w-sm flex-col gap-3 rounded-xl border border-border bg-[var(--webui-composer-bg)] p-5 shadow-xl"
          onClick={(event) => event.stopPropagation()}
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <h2 id="webui-new-folder-title" class="type-label text-foreground">
            {props.title ?? "New folder"}
          </h2>
          <label class="flex flex-col gap-1 text-11-regular text-muted-foreground">
            Folder name
            <input
              type="text"
              name="folder-name"
              autocomplete="off"
              class="rounded-md border border-border bg-transparent px-2 py-1.5 type-body-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--webui-focus-ring)]"
              value={draft()}
              ref={(el) => queueMicrotask(() => el?.focus())}
              onInput={(event) => setDraft(event.currentTarget.value)}
            />
          </label>
          <div class="flex items-center justify-end gap-2 pt-1">
            <button type="button" class={buttonClass} onClick={() => props.onClose()}>
              Cancel
            </button>
            <button type="submit" class={primaryButtonClass} disabled={name() == null}>
              {props.submitLabel ?? "Create"}
            </button>
          </div>
        </form>
      </div>
    </Portal>
  )
}
