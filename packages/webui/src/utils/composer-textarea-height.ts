export const COMPOSER_TEXTAREA_MIN_HEIGHT_PX = 64
const COMPOSER_TEXTAREA_MIN_HEIGHT_STORAGE_KEY = "webui-composer-textarea-min-height"

export function clampComposerTextareaHeight(
  heightPx: number,
  maxHeightPx: number,
  minHeightPx: number = COMPOSER_TEXTAREA_MIN_HEIGHT_PX,
): number {
  return Math.min(maxHeightPx, Math.max(minHeightPx, heightPx))
}

export function resolveComposerTextareaHeight(
  contentHeightPx: number,
  minHeightPx: number,
  maxHeightPx: number,
): number {
  return clampComposerTextareaHeight(Math.max(contentHeightPx, minHeightPx), maxHeightPx, minHeightPx)
}

export function resolveComposerResizeHeight(
  startHeightPx: number,
  startClientY: number,
  currentClientY: number,
  maxHeightPx: number,
  minHeightPx: number = COMPOSER_TEXTAREA_MIN_HEIGHT_PX,
): number {
  const delta = startClientY - currentClientY
  return clampComposerTextareaHeight(startHeightPx + delta, maxHeightPx, minHeightPx)
}

export function composerTextareaMaxHeightPx(el: HTMLTextAreaElement): number {
  const raw = getComputedStyle(el).maxHeight
  if (raw && raw !== "none" && raw !== "0px") {
    const px = parseFloat(raw)
    if (Number.isFinite(px) && px > 0) return px
  }
  const root = parseFloat(getComputedStyle(el.ownerDocument.documentElement).fontSize) || 16
  return Math.min(window.innerHeight * 0.7, 36 * root)
}

export function syncComposerTextareaHeight(
  el: HTMLTextAreaElement,
  minHeightPx: number = COMPOSER_TEXTAREA_MIN_HEIGHT_PX,
): void {
  el.style.height = "auto"
  const maxPx = composerTextareaMaxHeightPx(el)
  const clampedMin = clampComposerTextareaHeight(minHeightPx, maxPx)
  const sh = el.scrollHeight
  const next = resolveComposerTextareaHeight(sh, clampedMin, maxPx)
  el.style.minHeight = `${clampedMin}px`
  el.style.height = `${next}px`
  el.style.overflowY = sh > maxPx ? "auto" : "hidden"
}

export function readStoredComposerTextareaMinHeight(): number | null {
  if (typeof localStorage === "undefined") return null
  try {
    const raw = localStorage.getItem(COMPOSER_TEXTAREA_MIN_HEIGHT_STORAGE_KEY)
    if (!raw) return null
    const parsed = Number.parseInt(raw, 10)
    if (!Number.isFinite(parsed) || parsed < COMPOSER_TEXTAREA_MIN_HEIGHT_PX) return null
    return parsed
  } catch {
    return null
  }
}

export function persistComposerTextareaMinHeight(heightPx: number): void {
  if (typeof localStorage === "undefined") return
  try {
    localStorage.setItem(COMPOSER_TEXTAREA_MIN_HEIGHT_STORAGE_KEY, String(Math.round(heightPx)))
  } catch {}
}
