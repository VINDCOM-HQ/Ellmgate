const BOOT_SPLASH_ID = "boot-splash"
const BOOT_SPLASH_FADE_MS = 220

export function dismissBootSplash(): void {
  if (typeof document === "undefined") return

  const splash = document.getElementById(BOOT_SPLASH_ID)
  if (!splash) return

  const settledOpacity = getComputedStyle(splash).opacity
  splash.style.animation = "none"
  splash.style.opacity = settledOpacity

  requestAnimationFrame(() => {
    splash.style.transition = `opacity ${BOOT_SPLASH_FADE_MS}ms ease`
    splash.style.opacity = "0"
  })

  setTimeout(() => splash.remove(), BOOT_SPLASH_FADE_MS + 60)
}
