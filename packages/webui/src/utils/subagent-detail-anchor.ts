export type SubagentDetailAnchorPosition = {
  leftPx: number
  bottomPx: number
}

export function measureSubagentDetailAnchor(
  button: HTMLElement,
  viewportHeight = typeof window !== "undefined" ? window.innerHeight : 768,
): SubagentDetailAnchorPosition {
  const rect = button.getBoundingClientRect()
  return {
    leftPx: rect.left + rect.width / 2,
    bottomPx: viewportHeight - rect.top + 8,
  }
}
