import { createSignal, Match, onCleanup, onMount, Switch } from "solid-js"
import { scenarios, surfaceRuntime, surfaces, type DemoSurfaceId } from "@/data/product-demo-scenarios"
import { PANEL_ID, PauseButton, ScenarioSteps, SurfaceTabs, tabId } from "./product-demo/demo-controls"
import { DesktopSurface } from "./product-demo/desktop-surface"
import { createDemoPlayback } from "./product-demo/playback"
import { TuiSurface } from "./product-demo/tui-surface"
import { VscodeSurface } from "./product-demo/vscode-surface"
import { WebSurface } from "./product-demo/web-surface"

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)"

function reducedMotionQuery(): MediaQueryList | null {
  return typeof window === "undefined" || !window.matchMedia ? null : window.matchMedia(REDUCED_MOTION_QUERY)
}

export default function ProductDemo() {
  const query = reducedMotionQuery()
  const [surface, setSurface] = createSignal<DemoSurfaceId>("tui")
  const [reducedMotion, setReducedMotion] = createSignal(query?.matches ?? false)
  const playback = createDemoPlayback({ runtime: () => surfaceRuntime(surface()), reducedMotion })
  const [paused, setPaused] = createSignal(false)
  const [onScreen, setOnScreen] = createSignal(true)
  const [pageVisible, setPageVisible] = createSignal(true)
  const openingScenario = () => (reducedMotion() ? scenarios.length - 1 : 0)
  const canRun = () => !paused() && onScreen() && pageVisible()
  let root: HTMLDivElement | undefined

  function resume() {
    if (canRun()) playback.play(playback.scenarioIndex())
    else playback.stop()
  }

  function selectSurface(id: DemoSurfaceId) {
    if (id === surface()) return
    setSurface(id)
    playback.play(playback.scenarioIndex())
    if (!canRun()) playback.stop()
  }

  function selectScenario(index: number) {
    playback.play(index)
    if (!canRun()) playback.stop()
  }

  function togglePaused() {
    setPaused(!paused())
    resume()
  }

  function onMotionChange(event: MediaQueryListEvent) {
    setReducedMotion(event.matches)
    resume()
  }

  function onVisibilityChange() {
    setPageVisible(document.visibilityState === "visible")
    resume()
  }

  playback.play(openingScenario())

  onMount(() => {
    query?.addEventListener("change", onMotionChange)
    document.addEventListener("visibilitychange", onVisibilityChange)
    const observer =
      root && "IntersectionObserver" in window
        ? new IntersectionObserver((entries) => {
            const entry = entries[entries.length - 1]
            if (!entry || entry.isIntersecting === onScreen()) return
            setOnScreen(entry.isIntersecting)
            resume()
          })
        : undefined
    if (root) observer?.observe(root)
    onCleanup(() => observer?.disconnect())
  })
  onCleanup(() => {
    query?.removeEventListener("change", onMotionChange)
    document.removeEventListener("visibilitychange", onVisibilityChange)
    playback.stop()
  })

  const currentScenario = () => scenarios[playback.scenarioIndex()]

  return (
    <div class="pd-root" ref={root}>
      <div class="pd-frame">
        <div class="pd-frame-head">
          <SurfaceTabs surfaces={surfaces} selected={surface()} onSelect={selectSurface} />
        </div>
        <div class="pd-stage" role="tabpanel" id={PANEL_ID} aria-labelledby={tabId(surface())} tabindex="0">
          <p class="sr-only">
            {`Scenario ${playback.scenarioIndex() + 1} of ${scenarios.length}: ${currentScenario()?.title ?? ""}.`}
          </p>
          <div class="pd-mock" inert>
            <Switch>
              <Match when={surface() === "tui"}>
                <TuiSurface {...playback.stage()} />
              </Match>
              <Match when={surface() === "desktop"}>
                <DesktopSurface {...playback.stage()} />
              </Match>
              <Match when={surface() === "vscode"}>
                <VscodeSurface {...playback.stage()} />
              </Match>
              <Match when={surface() === "web"}>
                <WebSurface {...playback.stage()} />
              </Match>
            </Switch>
          </div>
        </div>
        <div class="pd-frame-foot">
          <ScenarioSteps scenarios={scenarios} current={playback.scenarioIndex()} onSelect={selectScenario} />
          <PauseButton paused={paused()} disabled={reducedMotion()} onToggle={togglePaused} />
        </div>
      </div>
      <p class="pd-caption">
        Rules are set once in the admin console. The Ellmgate engine behind the terminal, desktop and VS Code apps
        applies tool permissions, and the gateway applies model access and usage limits to every request, the browser
        included.
      </p>
    </div>
  )
}
