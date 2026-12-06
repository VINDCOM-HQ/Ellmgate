import { createEffect, onCleanup } from "solid-js"
import { useWebuiTheme } from "@/context/webui-theme"
import { mountTronGrid } from "@ellmgate-ai/ui/primitives/tron-grid"

const LIGHT_GRID_RGB = [15, 23, 42] as const

export function HeroBackdrop() {
  const { theme } = useWebuiTheme()
  let canvas: HTMLCanvasElement | undefined

  createEffect(() => {
    const light = theme() === "light"
    if (!canvas) return
    onCleanup(
      mountTronGrid(canvas, {
        maxAlpha: light ? 0.09 : 0.06,
        cellSize: light ? 72 : 60,
        lineWidth: light ? 1 : 1,
        ...(light ? { rgb: LIGHT_GRID_RGB } : {}),
      }),
    )
  })

  return (
    <div class="webui-hero-backdrop" aria-hidden="true">
      <canvas ref={canvas} class="webui-hero-backdrop__grid" />
      <div class="webui-hero-backdrop__orb webui-hero-backdrop__orb--primary" />
      <div class="webui-hero-backdrop__orb webui-hero-backdrop__orb--secondary" />
    </div>
  )
}
