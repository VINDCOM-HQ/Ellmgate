export type PagerKeyResult = { kind: "close" } | { kind: "goto"; index: number } | { kind: "ignore" }

export const lastIndex = (total: number) => Math.max(0, total - 1)

export function pagerKey(key: string, index: number, total: number): PagerKeyResult {
  if (key === "Escape") return { kind: "close" }
  if (total <= 1) return { kind: "ignore" }
  if (key === "ArrowLeft" && index > 0) return { kind: "goto", index: index - 1 }
  if (key === "ArrowRight" && index < lastIndex(total)) return { kind: "goto", index: index + 1 }
  return { kind: "ignore" }
}

export function pageAt<T>(pages: readonly T[], index: number): T | undefined {
  return pages[index] ?? pages[lastIndex(pages.length)]
}
