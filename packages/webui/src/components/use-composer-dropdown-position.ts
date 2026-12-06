import { createEffect, onCleanup, type Accessor } from "solid-js"
import {
  measureComposerDropdownPosition,
  type ComposerDropdownPlacement,
} from "@/components/composer-dropdown-placement"

type UseComposerDropdownPositionInput = {
  open: Accessor<boolean>
  rootEl: () => HTMLElement | undefined
  triggerEl: () => HTMLElement | undefined
  panelEl: () => HTMLElement | undefined
  setPlacement: (placement: ComposerDropdownPlacement) => void
  setLeftPx: (leftPx: number) => void
  estimatedPanelHeight?: number
}

export function useComposerDropdownPosition(input: UseComposerDropdownPositionInput): void {
  createEffect(() => {
    if (!input.open()) return

    const refresh = () => {
      const root = input.rootEl()
      const trigger = input.triggerEl()
      const panel = input.panelEl()
      if (!root || !trigger || !panel) return
      const position = measureComposerDropdownPosition({
        rootEl: root,
        triggerEl: trigger,
        panelEl: panel,
        estimatedPanelHeight: input.estimatedPanelHeight,
      })
      input.setPlacement(position.placement)
      input.setLeftPx(position.leftPx)
    }

    queueMicrotask(refresh)
    requestAnimationFrame(refresh)

    const panel = input.panelEl()
    const resizeObserver = panel ? new ResizeObserver(() => refresh()) : undefined
    if (panel) resizeObserver?.observe(panel)

    const onViewport = () => refresh()
    window.addEventListener("resize", onViewport)
    window.addEventListener("scroll", onViewport, true)

    onCleanup(() => {
      resizeObserver?.disconnect()
      window.removeEventListener("resize", onViewport)
      window.removeEventListener("scroll", onViewport, true)
    })
  })
}
