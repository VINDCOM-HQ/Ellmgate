export namespace WebviewWatchdog {
  export const READY_TIMEOUT_MS = 20_000

  export type Subscription = { readonly dispose: () => void }

  export type Surface = {
    readonly visible: () => boolean
    readonly onVisibilityChanged: (listener: () => void) => Subscription
  }

  export type Timers = {
    readonly set: (run: () => void, ms: number) => unknown
    readonly clear: (handle: unknown) => void
  }

  export type Watch = {
    readonly ready: () => void
    readonly dispose: () => void
  }

  export const SYSTEM_TIMERS: Timers = {
    set: (run, ms) => setTimeout(run, ms),
    clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  }

  export const ALWAYS_VISIBLE: Surface = {
    visible: () => true,
    onVisibilityChanged: () => ({ dispose: () => undefined }),
  }

  type Phase = "waiting" | "ready" | "stalled" | "disposed"

  class Watcher implements Watch {
    private _phase: Phase = "waiting"
    private _timer: unknown
    private readonly _subscription: Subscription

    constructor(
      private readonly _surface: Surface,
      private readonly _onStalled: () => void,
      private readonly _timers: Timers,
      private readonly _timeoutMs: number,
    ) {
      this._subscription = _surface.onVisibilityChanged(() => this.follow())
      this.follow()
    }

    ready(): void {
      if (this._phase === "disposed") return
      this._phase = "ready"
      this.disarm()
    }

    dispose(): void {
      this._phase = "disposed"
      this.disarm()
      this._subscription.dispose()
    }

    private follow(): void {
      if (this._phase !== "waiting") return
      if (!this._surface.visible()) {
        this.disarm()
        return
      }
      if (this._timer !== undefined) return
      this._timer = this._timers.set(() => this.expire(), this._timeoutMs)
    }

    private expire(): void {
      this._timer = undefined
      if (this._phase !== "waiting" || !this._surface.visible()) return
      this._phase = "stalled"
      this._onStalled()
    }

    private disarm(): void {
      if (this._timer === undefined) return
      this._timers.clear(this._timer)
      this._timer = undefined
    }
  }

  export function watch(
    surface: Surface,
    onStalled: () => void,
    timers: Timers = SYSTEM_TIMERS,
    timeoutMs: number = READY_TIMEOUT_MS,
  ): Watch {
    return new Watcher(surface, onStalled, timers, timeoutMs)
  }
}
