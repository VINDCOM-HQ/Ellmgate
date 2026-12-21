import { batch, createEffect, createMemo, on, onCleanup, type Accessor } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import type { EventFrame, SubAgentRun } from "@ellmgate-ai/sdk"
import { touchesTree } from "./sub-agent-tree"

export const TREE_REFRESH_MS = 300

type TreeInput = {
  sessionId: Accessor<string | undefined>
  list: (sessionId: string) => Promise<readonly SubAgentRun[]>
  listen: (handler: (frame: EventFrame) => void) => () => void
  delayMs?: number
}

export function createSubAgentTree(input: TreeInput) {
  const [state, setState] = createStore({ sessionId: undefined as string | undefined, runs: [] as SubAgentRun[] })
  const pending = { timer: undefined as ReturnType<typeof setTimeout> | undefined, request: 0 }
  const ids = createMemo(() => new Set(state.runs.map((run) => run.sessionId)))

  const load = (sessionId: string) => {
    const request = ++pending.request
    input
      .list(sessionId)
      .catch(() => [])
      .then((runs) => {
        if (request !== pending.request || input.sessionId() !== sessionId) return
        batch(() => {
          setState("sessionId", sessionId)
          setState("runs", reconcile([...runs], { key: "sessionId" }))
        })
      })
  }

  const cancelTimer = () => {
    if (pending.timer) clearTimeout(pending.timer)
    pending.timer = undefined
  }

  const schedule = (sessionId: string) => {
    cancelTimer()
    pending.timer = setTimeout(() => {
      pending.timer = undefined
      load(sessionId)
    }, input.delayMs ?? TREE_REFRESH_MS)
  }

  createEffect(
    on(input.sessionId, (sessionId) => {
      cancelTimer()
      pending.request++
      setState({ sessionId, runs: [] })
      if (sessionId) load(sessionId)
    }),
  )

  const stop = input.listen((frame) => {
    const sessionId = input.sessionId()
    if (sessionId && touchesTree(frame, sessionId, ids())) schedule(sessionId)
  })

  onCleanup(() => {
    cancelTimer()
    stop()
  })

  return {
    runs: () => (state.sessionId === input.sessionId() ? state.runs : []),
    refresh: () => {
      const sessionId = input.sessionId()
      if (sessionId) load(sessionId)
    },
  }
}
