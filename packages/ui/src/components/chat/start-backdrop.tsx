import { For, onCleanup, onMount, type JSX } from "solid-js"
import { mountTronGrid } from "@ellmgate-ai/ui/primitives/tron-grid"

const FADE_IN = "linear-gradient(to bottom, transparent, black 96px)"

type Glow = { size: number; position: JSX.CSSProperties; role: "--primary" | "--accent"; strength: number }

const GLOWS: readonly Glow[] = [
  { size: 500, position: { top: "0px", right: "-100px" }, role: "--primary", strength: 12 },
  { size: 400, position: { bottom: "-80px", left: "-60px" }, role: "--accent", strength: 10 },
]

const glowStyle = (glow: Glow): JSX.CSSProperties => ({
  ...glow.position,
  width: `${glow.size}px`,
  height: `${glow.size}px`,
  filter: "blur(80px)",
  background: `color-mix(in srgb, var(${glow.role}) ${glow.strength}%, transparent)`,
})

const GRID_ALPHA = 0.16

export function ChatStartBackdrop(props: { dark: boolean }) {
  let canvas: HTMLCanvasElement | undefined

  onMount(() => {
    if (!canvas) return
    onCleanup(mountTronGrid(canvas, { maxAlpha: GRID_ALPHA }))
  })

  return (
    <div
      class="pointer-events-none absolute inset-0 z-0 overflow-hidden"
      style={{ "mask-image": FADE_IN, "-webkit-mask-image": FADE_IN }}
      aria-hidden="true"
    >
      <canvas
        ref={canvas}
        class="absolute inset-0 block size-full"
        style={{ opacity: props.dark ? 0.06 / GRID_ALPHA : 1 }}
      />
      <For each={GLOWS}>{(glow) => <div class="absolute rounded-full" style={glowStyle(glow)} />}</For>
    </div>
  )
}
