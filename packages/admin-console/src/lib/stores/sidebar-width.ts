export const SIDEBAR_EXPANDED_WIDTH = 224
export const SIDEBAR_COLLAPSED_WIDTH = 64

export function clampSidebarDragWidth(width: number): number {
  if (!Number.isFinite(width)) return SIDEBAR_EXPANDED_WIDTH
  return Math.min(SIDEBAR_EXPANDED_WIDTH, Math.max(SIDEBAR_COLLAPSED_WIDTH, Math.round(width)))
}

export function resolveSidebarCollapsedFromWidth(width: number): boolean {
  const midpoint = (SIDEBAR_COLLAPSED_WIDTH + SIDEBAR_EXPANDED_WIDTH) / 2
  return clampSidebarDragWidth(width) < midpoint
}
