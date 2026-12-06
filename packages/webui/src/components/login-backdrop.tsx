import { onCleanup, onMount, Show } from "solid-js"
import { mountTronGrid } from "@ellmgate-ai/ui/primitives/tron-grid"
import "@ellmgate-ai/ui/styles/auth-shell"

export function LoginBackdrop(props: { readonly watermark?: string }) {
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
      <Show when={props.watermark}>
        {(src) => <img data-slot="auth-watermark" src={src()} alt="" draggable={false} />}
      </Show>
    </div>
  )
}
