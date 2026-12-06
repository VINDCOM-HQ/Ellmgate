import { describe, expect, it } from "bun:test"
import { WebviewWatchdog } from "./webview-watchdog"

type Clock = WebviewWatchdog.Timers & { readonly fire: () => void; readonly pending: () => number }

function manualClock(): Clock {
  const timers = new Map<number, () => void>()
  const ids = { next: 1 }
  return {
    set: (run) => {
      const id = ids.next++
      timers.set(id, run)
      return id
    },
    clear: (handle) => {
      timers.delete(handle as number)
    },
    fire: () => {
      const due = [...timers.entries()]
      timers.clear()
      due.forEach(([, run]) => run())
    },
    pending: () => timers.size,
  }
}

type View = WebviewWatchdog.Surface & { readonly show: () => void; readonly hide: () => void }

function view(initiallyVisible: boolean): View {
  const state = { visible: initiallyVisible }
  const listeners = new Set<() => void>()
  const change = (visible: boolean) => {
    state.visible = visible
    listeners.forEach((listener) => listener())
  }
  return {
    visible: () => state.visible,
    onVisibilityChanged: (listener) => {
      listeners.add(listener)
      return { dispose: () => listeners.delete(listener) }
    },
    show: () => change(true),
    hide: () => change(false),
  }
}

describe("WebviewWatchdog", () => {
  it("reports a visible webview that never says it is ready", () => {
    const clock = manualClock()
    const stalled: string[] = []
    WebviewWatchdog.watch(view(true), () => stalled.push("stalled"), clock)
    clock.fire()
    expect(stalled).toEqual(["stalled"])
  })

  it("stays quiet once the webview says it is ready", () => {
    const clock = manualClock()
    const stalled: string[] = []
    const watch = WebviewWatchdog.watch(view(true), () => stalled.push("stalled"), clock)
    watch.ready()
    clock.fire()
    expect(stalled).toEqual([])
    expect(clock.pending()).toBe(0)
  })

  it("does not count time while the view is hidden", () => {
    const clock = manualClock()
    const stalled: string[] = []
    const panel = view(false)
    WebviewWatchdog.watch(panel, () => stalled.push("stalled"), clock)
    expect(clock.pending()).toBe(0)
    panel.show()
    panel.hide()
    expect(clock.pending()).toBe(0)
    clock.fire()
    expect(stalled).toEqual([])
    panel.show()
    clock.fire()
    expect(stalled).toEqual(["stalled"])
  })

  it("reports a stalled webview once", () => {
    const clock = manualClock()
    const stalled: string[] = []
    const panel = view(true)
    WebviewWatchdog.watch(panel, () => stalled.push("stalled"), clock)
    clock.fire()
    panel.hide()
    panel.show()
    clock.fire()
    expect(stalled).toEqual(["stalled"])
  })

  it("stops watching when the view is disposed", () => {
    const clock = manualClock()
    const stalled: string[] = []
    const panel = view(true)
    const watch = WebviewWatchdog.watch(panel, () => stalled.push("stalled"), clock)
    watch.dispose()
    panel.show()
    clock.fire()
    watch.ready()
    expect(stalled).toEqual([])
    expect(clock.pending()).toBe(0)
  })

  it("waits twenty seconds by default", () => {
    const delays: number[] = []
    const watch = WebviewWatchdog.watch(WebviewWatchdog.ALWAYS_VISIBLE, () => undefined, {
      set: (_run, ms) => {
        delays.push(ms)
        return 1
      },
      clear: () => undefined,
    })
    watch.dispose()
    expect(delays).toEqual([20_000])
  })
})
