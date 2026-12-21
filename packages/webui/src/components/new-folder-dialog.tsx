import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js"
import { Portal } from "solid-js/web"
import { folderNameFrom } from "@/components/session-folder-menu"
import { SolarAltArrowDown } from "@/components/solar-linear-icons"
import type { GatewayFolder } from "@/api/gateway-client"

type MoveFolder = {
  current: string | null
  folders: () => GatewayFolder[]
  create: (name: string) => Promise<string | null>
  apply: (id: string | null) => Promise<boolean>
}

export function NewFolderDialog(props: {
  onCreate?: (name: string) => Promise<boolean>
  onClose: () => void
  title?: string
  initialName?: string
  submitLabel?: string
  move?: MoveFolder
}) {
  let dialog!: HTMLDialogElement
  const [draft, setDraft] = createSignal(props.initialName ?? "")
  const [destination, setDestination] = createSignal(props.move?.current ?? "")
  const [newDestination, setNewDestination] = createSignal<{ id: string; name: string }>()
  const [pending, setPending] = createSignal(false)
  const [error, setError] = createSignal("")
  const naming = () => !props.move || destination() === "new"
  const name = () => folderNameFrom(draft())
  const folders = createMemo(() => {
    const saved = [...(props.move?.folders() ?? [])]
    const created = newDestination()
    if (created && !saved.some((f) => f.id === created.id)) return [...saved, created]
    return saved.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }))
  })
  const canSubmit = () => !pending() && (naming() ? !!name() : destination() !== (props.move?.current ?? ""))

  async function submit() {
    if (!canSubmit()) return
    setPending(true)
    setError("")
    try {
      if (props.move) {
        let id = destination() || null
        if (id === "new") {
          const value = name()!
          id = await props.move.create(value)
          if (!id) {
            setError("Could not create this folder. Try again.")
            return
          }
          setNewDestination({ id, name: value })
          setDestination(id)
        }
        if (!(await props.move.apply(id))) {
          setError("The chat was not moved. Try again or choose another folder.")
          return
        }
      } else if (!(await props.onCreate?.(name()!))) {
        setError("Could not save this folder. Try again.")
        return
      }
      props.onClose()
    } catch {
      setError("Could not save your change. Try again.")
    } finally {
      setPending(false)
    }
  }

  function close() {
    if (!pending()) props.onClose()
  }

  onMount(() => {
    dialog.showModal()
    dialog.querySelector<HTMLElement>("select, input")?.focus()
  })
  onCleanup(() => {
    if (dialog.open) dialog.close()
  })

  return (
    <Portal>
      <dialog
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="webui-new-folder-title"
        class="webui-folder-dialog"
        on:cancel={(event) => {
          event.preventDefault()
          close()
        }}
        on:click={(event) => {
          if (event.target === dialog) close()
        }}
        on:keydown={(event) => {
          event.stopPropagation()
          if (event.key === "Escape") {
            event.preventDefault()
            close()
          }
          if (event.key !== "Tab") return
          const focusable = dialog.querySelectorAll<HTMLElement>(
            "button:not(:disabled), select:not(:disabled), input:not(:disabled)",
          )
          const first = focusable[0]
          const last = focusable[focusable.length - 1]
          if (
            !first ||
            (event.shiftKey && document.activeElement === first) ||
            (!event.shiftKey && document.activeElement === last)
          ) {
            event.preventDefault()
            ;(event.shiftKey ? last : first)?.focus()
          }
        }}
      >
        <form
          aria-busy={pending()}
          on:submit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <h2 id="webui-new-folder-title" class="type-label text-foreground">
            {props.title ?? (props.move ? "Move to folder" : "New folder")}
          </h2>
          <Show when={props.move}>
            <label>
              Destination
              <span class="webui-folder-destination">
                <select
                  disabled={pending()}
                  value={destination()}
                  on:change={(event) => {
                    setDestination(event.currentTarget.value)
                    setError("")
                  }}
                >
                  <option value="">No folder</option>
                  <For each={folders()}>{(folder) => <option value={folder.id}>{folder.name}</option>}</For>
                  <option value="new">New folder…</option>
                </select>
                <SolarAltArrowDown size={18} />
              </span>
            </label>
          </Show>
          <Show when={naming()}>
            <label>
              Folder name
              <input
                type="text"
                name="folder-name"
                autocomplete="off"
                disabled={pending()}
                aria-invalid={draft().trim().length > 0 && !name()}
                aria-describedby={draft().trim().length > 0 && !name() ? "folder-length-error" : undefined}
                value={draft()}
                on:input={(event) => {
                  setDraft(event.currentTarget.value)
                  setError("")
                }}
              />
            </label>
            <Show when={draft().trim().length > 0 && !name()}>
              <p id="folder-length-error" role="status">
                Use up to 100 characters.
              </p>
            </Show>
          </Show>
          <Show when={error()}>
            <p role="alert">{error()}</p>
          </Show>
          <div class="webui-folder-dialog-actions">
            <button type="button" disabled={pending()} on:click={close}>
              Cancel
            </button>
            <button type="submit" disabled={!canSubmit()}>
              {props.submitLabel ?? (props.move ? "Move" : "Create")}
            </button>
          </div>
        </form>
      </dialog>
    </Portal>
  )
}
