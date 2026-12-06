export type ComposerSelectMenuScrollMetrics = {
  scrollable: boolean
  thumbTopPercent: number
  thumbHeightPercent: number
  atTop: boolean
  atBottom: boolean
}

export function measureComposerSelectMenuScroll(element: HTMLElement): ComposerSelectMenuScrollMetrics {
  const { scrollTop, scrollHeight, clientHeight } = element
  const overflow = scrollHeight - clientHeight > 1
  if (!overflow) {
    return {
      scrollable: false,
      thumbTopPercent: 0,
      thumbHeightPercent: 100,
      atTop: true,
      atBottom: true,
    }
  }

  const thumbHeightPercent = Math.max((clientHeight / scrollHeight) * 100, 12)
  const travel = 100 - thumbHeightPercent
  const thumbTopPercent = (scrollTop / (scrollHeight - clientHeight)) * travel

  return {
    scrollable: true,
    thumbTopPercent,
    thumbHeightPercent,
    atTop: scrollTop <= 1,
    atBottom: scrollTop + clientHeight >= scrollHeight - 1,
  }
}
