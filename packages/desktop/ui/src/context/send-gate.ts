import { createEffect, createMemo, createSignal, on, onCleanup, untrack, type Accessor } from "solid-js"

export type SendBlock = "config_loading" | "config_pending"

export const CONFIG_PENDING_RELEASE_MS = 15_000

type Cancel = () => void
type ReloadPhase = "idle" | "awaiting_start" | "reloading"
type Schedule = (run: () => void, ms: number) => Cancel

const scheduleTimeout: Schedule = (run, ms) => {
  const handle = setTimeout(run, ms)
  return () => clearTimeout(handle)
}

export function sendBlockReason(input: { firstLoaded: boolean; pending: boolean }): SendBlock | undefined {
  if (!input.firstLoaded) return "config_loading"
  if (input.pending) return "config_pending"
  return undefined
}

export function createSendGate(input: {
  directory: Accessor<string>
  loaded: Accessor<boolean>
  reload: () => void
  releaseAfterMs?: number
  schedule?: Schedule
}) {
  const schedule = input.schedule ?? scheduleTimeout
  const releaseAfterMs = input.releaseAfterMs ?? CONFIG_PENDING_RELEASE_MS
  const [firstLoaded, setFirstLoaded] = createSignal(untrack(input.loaded))
  const [pending, setPending] = createSignal(false)
  const [phase, setPhase] = createSignal<ReloadPhase>("idle")
  const [cancelRelease, setCancelRelease] = createSignal<Cancel | undefined>(undefined)

  const release = () => {
    untrack(cancelRelease)?.()
    setCancelRelease(undefined)
    setPhase("idle")
    setPending(false)
  }

  createEffect(
    on(
      input.directory,
      () => {
        release()
        setFirstLoaded(untrack(input.loaded))
      },
      { defer: true },
    ),
  )

  createEffect(
    on(input.loaded, (now, previous) => {
      const current = untrack(phase)
      if (!now) {
        if (previous === true && current === "awaiting_start") setPhase("reloading")
        return
      }
      setFirstLoaded(true)
      if (previous === false && current === "reloading") release()
    }),
  )

  onCleanup(() => untrack(cancelRelease)?.())

  const markPending = () => {
    untrack(cancelRelease)?.()
    const cancel = schedule(release, releaseAfterMs)
    setCancelRelease(() => cancel)
    setPhase("awaiting_start")
    setPending(true)
    input.reload()
  }

  return {
    blocked: createMemo(() => sendBlockReason({ firstLoaded: firstLoaded(), pending: pending() })),
    markPending,
  }
}
