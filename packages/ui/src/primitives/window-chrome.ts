export const WINDOW_CHROME_ATTRIBUTE = "data-window-chrome"

type Closest = Readonly<{ closest: (selector: string) => unknown }>

type OutsideInteraction = Readonly<{
  detail: Readonly<{ originalEvent: Readonly<{ target: unknown }> }>
  preventDefault: () => void
}>

function canClimb(target: unknown): target is Closest {
  return typeof target === "object" && target !== null && typeof (target as Closest).closest === "function"
}

export function isWindowChrome(target: unknown): boolean {
  return canClimb(target) && target.closest(`[${WINDOW_CHROME_ATTRIBUTE}]`) != null
}

export function keepOpenForWindowChrome(event: OutsideInteraction): void {
  if (isWindowChrome(event.detail.originalEvent.target)) event.preventDefault()
}
