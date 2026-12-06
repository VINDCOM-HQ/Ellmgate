import { describe, expect, test } from "bun:test"
import { OLDER_HISTORY_EDGE_PX, createOlderHistory, userTurnsIn, wantsOlderHistory } from "./older-history"

const ready = { scrollTop: 0, turnStart: 0, hasOlder: true, loading: false }

describe("wantsOlderHistory", () => {
  test("asks for an older page at the top of a fully rendered window", () => {
    expect(wantsOlderHistory(ready)).toBe(true)
    expect(wantsOlderHistory({ ...ready, scrollTop: OLDER_HISTORY_EDGE_PX })).toBe(true)
  })

  test("waits while away from the top, while turns are still unrendered, while loading or when none is left", () => {
    expect(wantsOlderHistory({ ...ready, scrollTop: OLDER_HISTORY_EDGE_PX + 1 })).toBe(false)
    expect(wantsOlderHistory({ ...ready, turnStart: 3 })).toBe(false)
    expect(wantsOlderHistory({ ...ready, loading: true })).toBe(false)
    expect(wantsOlderHistory({ ...ready, hasOlder: false })).toBe(false)
  })
})

describe("userTurnsIn", () => {
  test("counts only user turns", () => {
    expect(userTurnsIn([{ role: "user" }, { role: "assistant" }, { role: "user" }])).toBe(2)
    expect(userTurnsIn([])).toBe(0)
  })
})

describe("createOlderHistory", () => {
  function harness(overrides: { hasOlder?: boolean; turnStart?: number; added?: Array<{ role: string }> } = {}) {
    const state = { turnStart: overrides.turnStart ?? 0, loads: 0, backfills: 0 }
    const older = createOlderHistory({
      sessionId: () => "sn_1",
      turnStart: () => state.turnStart,
      hasOlder: () => overrides.hasOlder ?? true,
      loading: () => false,
      load: async (_sessionId, onPrepend) => {
        state.loads += 1
        onPrepend(overrides.added ?? [{ role: "user" }, { role: "assistant" }, { role: "user" }])
      },
      shiftTurnStart: (by) => {
        state.turnStart += by
      },
      scheduleBackfill: () => {
        state.backfills += 1
      },
    })
    return { older, state }
  }

  test("keeps the rendered window still and backfills the older turns", async () => {
    const { older, state } = harness()
    await older.request()
    expect(state.loads).toBe(1)
    expect(state.turnStart).toBe(2)
    expect(state.backfills).toBe(1)
  })

  test("does nothing when no older page is left or the window is not fully rendered", async () => {
    const none = harness({ hasOlder: false })
    await none.older.request()
    expect(none.state.loads).toBe(0)
    const partial = harness({ turnStart: 5 })
    await partial.older.request()
    expect(partial.state.loads).toBe(0)
  })

  test("onScroll only loads near the top", async () => {
    const { older, state } = harness()
    await older.onScroll(OLDER_HISTORY_EDGE_PX + 50)
    expect(state.loads).toBe(0)
    await older.onScroll(10)
    expect(state.loads).toBe(1)
  })
})
