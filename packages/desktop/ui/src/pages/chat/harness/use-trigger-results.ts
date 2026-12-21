import { createEffect, createMemo, on, onCleanup, type Accessor } from "solid-js"
import { createStore } from "solid-js/store"
import type { HarnessTriggerRanEvent } from "@ellmgate-ai/sdk"
import {
  earlierTriggers,
  placeEarlier,
  shownTriggers,
  type EarlierTrigger,
  type StoredTrigger,
  type TurnAnchor,
} from "./earlier-triggers"
import {
  MAX_RESULTS_PER_TURN,
  countsForOpenSession,
  recordTrigger,
  triggerResult,
  type TriggerBook,
  type TriggerResult,
} from "./trigger-results"

export type TriggerInput = {
  sessionId: Accessor<string | undefined>
  latestTurnId: Accessor<string | undefined>
  treeSessions: Accessor<ReadonlySet<string>>
  turns: Accessor<readonly TurnAnchor[]>
  turnOfMessage: (messageId: string) => string | undefined
  listTriggers: (sessionId: string) => Promise<readonly StoredTrigger[]>
  onReconnect: (handler: () => void) => () => void
}

const NONE: readonly TriggerResult[] = []

function createListLoader(input: TriggerInput, apply: (listed: readonly EarlierTrigger[]) => void) {
  const pending = { request: 0 }
  const load = (sessionId: string) => {
    const request = ++pending.request
    input
      .listTriggers(sessionId)
      .then((stored) => {
        if (request === pending.request) apply(earlierTriggers(stored))
      })
      .catch(() => undefined)
  }
  const reloadOpen = () => {
    const sessionId = input.sessionId()
    if (sessionId) load(sessionId)
  }
  createEffect(
    on(input.sessionId, () => {
      pending.request++
      apply([])
      reloadOpen()
    }),
  )
  onCleanup(input.onReconnect(reloadOpen))
}

export function createTriggerResults(input: TriggerInput) {
  const [state, setState] = createStore({
    live: {} as TriggerBook,
    listed: [] as readonly EarlierTrigger[],
  })

  createListLoader(input, (listed) => setState("listed", listed))

  const shown = createMemo(() => {
    const sessionId = input.sessionId()
    if (!sessionId) return {}
    const placed = placeEarlier(state.listed, input.turns(), input.turnOfMessage)
    return shownTriggers(placed, state.live[sessionId] ?? {})
  })

  const record = (event: HarnessTriggerRanEvent) => {
    const sessionId = input.sessionId()
    const turnId = input.latestTurnId()
    if (!sessionId || !turnId || !countsForOpenSession(event, sessionId, input.treeSessions())) return
    setState("live", (book) => recordTrigger(book, sessionId, turnId, triggerResult(event)))
  }

  const triggersFor = (turnId: string) => shown()[turnId]?.slice(-MAX_RESULTS_PER_TURN) ?? NONE

  return { record, triggersFor }
}
