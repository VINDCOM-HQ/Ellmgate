export const COMPOSER_DROPDOWN_EDGE_GAP = 10
export const COMPOSER_DROPDOWN_VIEWPORT_PAD = 16
export const COMPOSER_DROPDOWN_ESTIMATED_HEIGHT_PX = 288

export const COMPOSER_DROPDOWN_PANEL_CLASS =
  "absolute z-[80] flex w-max min-w-full max-w-[min(32rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-border bg-[var(--webui-composer-bg)] p-1.5 type-label-sm text-foreground shadow-xl"

export const COMPOSER_DROPDOWN_PANEL_SCROLL_CLASS = "max-h-[min(18rem,42vh)] min-h-0"

export const COMPOSER_DROPDOWN_ROW_CLASS =
  "flex min-h-[36px] w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-left type-body-sm text-foreground transition-colors hover:bg-[color:var(--webui-hover-medium)] outline-none"

export function composerDropdownRowSelectedClass(selected: boolean): string {
  return selected ? "text-link" : ""
}

export type ComposerDropdownPlacement = "above" | "below"

export type ComposerDropdownPosition = {
  placement: ComposerDropdownPlacement
  leftPx: number
}

export type ComposerDropdownViewport = {
  width: number
  height: number
}

function readViewport(viewport?: ComposerDropdownViewport): ComposerDropdownViewport {
  if (viewport) return viewport
  if (typeof window !== "undefined") {
    return { width: window.innerWidth, height: window.innerHeight }
  }
  return { width: 1024, height: 768 }
}

export function resolveComposerDropdownVerticalPlacement(
  anchorRect: DOMRect,
  panelHeight: number,
  viewport?: ComposerDropdownViewport,
): ComposerDropdownPlacement {
  const { height } = readViewport(viewport)
  const margin = COMPOSER_DROPDOWN_VIEWPORT_PAD
  const gap = COMPOSER_DROPDOWN_EDGE_GAP
  const spaceBelow = height - anchorRect.bottom - margin
  const spaceAbove = anchorRect.top - margin
  const need = panelHeight + gap
  const fitsBelow = spaceBelow >= need
  const fitsAbove = spaceAbove >= need
  if (fitsBelow) return "below"
  if (fitsAbove) return "above"
  return spaceAbove > spaceBelow ? "above" : "below"
}

export function resolveComposerDropdownLeftPx(
  rootRect: DOMRect,
  pillRect: DOMRect,
  panelWidth: number,
  viewport?: ComposerDropdownViewport,
): number {
  const { width } = readViewport(viewport)
  const pad = COMPOSER_DROPDOWN_VIEWPORT_PAD
  let left = pillRect.left - rootRect.left
  let viewportLeft = rootRect.left + left
  if (viewportLeft + panelWidth > width - pad) {
    left -= viewportLeft + panelWidth - (width - pad)
  }
  viewportLeft = rootRect.left + left
  if (viewportLeft < pad) {
    left += pad - viewportLeft
  }
  return Math.round(left)
}

function resolveComposerDropdownPill(rootEl: HTMLElement, triggerEl: HTMLElement): HTMLElement {
  const ancestor = rootEl.closest(".webui-composer-pill") as HTMLElement | null
  if (ancestor) return ancestor
  const descendant = rootEl.querySelector(".webui-composer-pill") as HTMLElement | null
  if (descendant) return descendant
  return triggerEl
}

export function measureComposerDropdownPosition(input: {
  rootEl: HTMLElement
  triggerEl: HTMLElement
  panelEl: HTMLElement
  estimatedPanelHeight?: number
}): ComposerDropdownPosition {
  const anchorEl = resolveComposerDropdownPill(input.rootEl, input.triggerEl)
  const anchorRect = anchorEl.getBoundingClientRect()
  const rootRect = input.rootEl.getBoundingClientRect()
  const pillRect = anchorRect
  const panelHeight =
    input.panelEl.offsetHeight > 0
      ? input.panelEl.offsetHeight
      : (input.estimatedPanelHeight ?? COMPOSER_DROPDOWN_ESTIMATED_HEIGHT_PX)
  const panelWidth =
    input.panelEl.offsetWidth > 0 ? input.panelEl.offsetWidth : Math.max(pillRect.width, anchorRect.width)

  return {
    placement: resolveComposerDropdownVerticalPlacement(anchorRect, panelHeight),
    leftPx: resolveComposerDropdownLeftPx(rootRect, pillRect, panelWidth),
  }
}

export function composerDropdownPlacementClassList(placement: ComposerDropdownPlacement): Record<string, boolean> {
  return {
    "top-full": placement === "below",
    "mt-2.5": placement === "below",
    "bottom-full": placement === "above",
    "mb-2.5": placement === "above",
  }
}
