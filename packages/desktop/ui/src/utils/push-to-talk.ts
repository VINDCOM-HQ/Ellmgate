import { createSignal, onCleanup, onMount } from "solid-js"

export type PushToTalkHandle = {
  readonly isHolding: () => boolean
  readonly isActive: () => boolean
  activate: () => void
  deactivate: () => void
}

type PushToTalkOptions = {
  onPressStart: () => void
  onPressEnd: () => void
  containerRef: () => HTMLElement | undefined
}

function isFormControl(el: Element | null): boolean {
  if (!el) return false
  const tag = el.tagName
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true
  if ((el as HTMLElement).isContentEditable) return true
  return false
}

export function createPushToTalk(opts: PushToTalkOptions): PushToTalkHandle {
  const [holding, setHolding] = createSignal(false)
  const [active, setActive] = createSignal(false)

  const onKeyDown = (e: KeyboardEvent) => {
    if (!active()) return
    if (e.key !== " ") return
    if (e.repeat) return

    const container = opts.containerRef()
    if (!container) return
    if (!container.contains(document.activeElement) && document.activeElement !== container) return
    if (isFormControl(document.activeElement)) return

    e.preventDefault()
    e.stopPropagation()
    setHolding(true)
    opts.onPressStart()
  }

  const onKeyUp = (e: KeyboardEvent) => {
    if (!active()) return
    if (e.key !== " ") return
    if (!holding()) return

    e.preventDefault()
    e.stopPropagation()
    setHolding(false)
    opts.onPressEnd()
  }

  const onBlur = () => {
    if (!holding()) return
    setHolding(false)
    opts.onPressEnd()
  }

  onMount(() => {
    window.addEventListener("keydown", onKeyDown, true)
    window.addEventListener("keyup", onKeyUp, true)
    window.addEventListener("blur", onBlur)
    onCleanup(() => {
      window.removeEventListener("keydown", onKeyDown, true)
      window.removeEventListener("keyup", onKeyUp, true)
      window.removeEventListener("blur", onBlur)
    })
  })

  return {
    isHolding: holding,
    isActive: active,
    activate: () => setActive(true),
    deactivate: () => {
      setActive(false)
      if (holding()) {
        setHolding(false)
        opts.onPressEnd()
      }
    },
  }
}
