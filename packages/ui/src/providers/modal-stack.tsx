import { Dialog as KobalteDialog } from "@kobalte/core/dialog"
import {
  createContext,
  createEffect,
  createRoot,
  createSignal,
  getOwner,
  type JSX,
  onCleanup,
  type Owner,
  type ParentProps,
  runWithOwner,
  useContext,
} from "solid-js"

export type ModalView = () => JSX.Element

type ShownModal = {
  readonly serial: number
  readonly view: JSX.Element
  readonly owner: Owner
  readonly onDismiss?: () => void
  readonly dispose: () => void
  readonly fadeOut: () => void
}

const FADE_OUT_MS = 100

function listenForEscape(dismiss: () => void) {
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented) return
    const target = event.target
    if (
      target instanceof Element &&
      target.closest(
        '[data-component="chooser-panel"][data-expanded], [data-slot="chooser-anchor"][aria-expanded="true"]',
      )
    )
      return
    event.preventDefault()
    event.stopPropagation()
    dismiss()
  }
  window.addEventListener("keydown", onKey, true)
  onCleanup(() => window.removeEventListener("keydown", onKey, true))
}

function createModalStack() {
  const [shown, setShown] = createSignal<ShownModal>()
  const state = { serial: 0, leaving: false, timer: undefined as ReturnType<typeof setTimeout> | undefined }

  const stopTimer = () => {
    clearTimeout(state.timer)
    state.timer = undefined
  }
  onCleanup(stopTimer)

  const dismiss = () => {
    const modal = shown()
    if (!modal || state.leaving) return
    state.leaving = true
    modal.onDismiss?.()
    modal.fadeOut()
    stopTimer()
    state.timer = setTimeout(() => {
      state.timer = undefined
      modal.dispose()
      if (shown()?.serial === modal.serial) setShown(undefined)
      state.leaving = false
    }, FADE_OUT_MS)
  }

  createEffect(() => {
    if (shown()) listenForEscape(dismiss)
  })

  const build = (render: ModalView, owner: Owner) =>
    runWithOwner(owner, () =>
      createRoot((dispose) => {
        const [isOpen, setOpen] = createSignal(true)
        const view = (
          <KobalteDialog modal open={isOpen()} onOpenChange={(next) => next || dismiss()}>
            <KobalteDialog.Portal>
              <KobalteDialog.Overlay data-component="modal-scrim" onClick={dismiss} />
              {render()}
            </KobalteDialog.Portal>
          </KobalteDialog>
        )
        return { view, dispose, fadeOut: () => setOpen(false) }
      }),
    )

  const open = (render: ModalView, owner: Owner, onDismiss?: () => void) => {
    shown()?.dispose()
    setShown(undefined)
    stopTimer()
    state.leaving = false
    const built = build(render, owner)
    if (!built) return
    state.serial += 1
    setShown({ ...built, serial: state.serial, owner, onDismiss })
  }

  return { shown, open, dismiss }
}

type ModalStack = ReturnType<typeof createModalStack>

const ModalStackContext = createContext<ModalStack>()

export function ModalStackProvider(props: ParentProps) {
  const stack = createModalStack()
  return (
    <ModalStackContext.Provider value={stack}>
      {props.children}
      <div data-component="modal-stack">{stack.shown()?.view}</div>
    </ModalStackContext.Provider>
  )
}

export function useModalStack() {
  const stack = useContext(ModalStackContext)
  const owner = getOwner()
  if (!stack || !owner) throw new Error("useModalStack needs a ModalStackProvider above it")
  return {
    get current() {
      return stack.shown()
    },
    open(render: ModalView, onDismiss?: () => void) {
      stack.open(render, stack.shown()?.owner ?? owner, onDismiss)
    },
    dismiss() {
      stack.dismiss()
    },
  }
}
