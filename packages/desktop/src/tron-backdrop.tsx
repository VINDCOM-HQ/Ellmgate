import { onCleanup, onMount } from "solid-js"
import { mountTronGrid } from "@ellmgate-ai/ui/primitives/tron-grid"

export function TronBackdrop() {
  let canvas: HTMLCanvasElement | undefined

  onMount(() => {
    if (!canvas) return
    onCleanup(mountTronGrid(canvas))
  })

  return (
    <div data-component="auth-backdrop" aria-hidden="true">
      <canvas ref={canvas} data-slot="auth-grid" />
      <div data-slot="auth-orb" data-tone="primary" />
      <div data-slot="auth-orb" data-tone="accent" />
      <img data-slot="auth-watermark" src="/logo-light.svg" alt="" draggable={false} />
    </div>
  )
}
