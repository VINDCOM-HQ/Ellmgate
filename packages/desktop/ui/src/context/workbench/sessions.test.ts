import { describe, expect, it, spyOn } from "bun:test"
import { createRoot } from "solid-js"
import { createStore } from "solid-js/store"
import { createSessionControls, PENDING_MESSAGE_TTL_MS } from "./sessions"
import { initialWorkbenchState, type WorkbenchState } from "./state"
import type { createScrollMemory } from "./scroll-memory"

function setup(seed: Partial<WorkbenchState> = {}) {
  const [store, setStore] = createStore<WorkbenchState>({ ...initialWorkbenchState(), ...seed })
  const pruned: string[] = []
  const touched: string[] = []
  const controls = createSessionControls({
    store,
    setStore,
    scroll: {} as ReturnType<typeof createScrollMemory>,
    ensureKey: () => undefined,
    touch: (key) => touched.push(key),
    prune: (keep) => pruned.push(keep),
    activeKey: () => undefined,
  })
  return { store, controls, pruned, touched }
}

describe("pendingMessage", () => {
  it("hands a fresh pending message back once and clears it", () => {
    const { store, controls, touched, pruned } = setup()
    controls.pendingMessage.set("dir/a", "msg_1")
    expect(touched).toEqual(["dir/a"])
    expect(pruned).toEqual(["dir/a"])
    expect(controls.pendingMessage.consume("dir/a")).toBe("msg_1")
    expect(store.sessionView["dir/a"]?.pendingMessage).toBeUndefined()
    expect(store.sessionView["dir/a"]?.pendingMessageAt).toBeUndefined()
    expect(controls.pendingMessage.consume("dir/a")).toBeUndefined()
  })

  it("only prunes when the view is first created", () => {
    const { controls, pruned } = setup()
    controls.pendingMessage.set("dir/a", "msg_1")
    controls.pendingMessage.set("dir/a", "msg_2")
    expect(pruned).toEqual(["dir/a"])
    expect(controls.pendingMessage.consume("dir/a")).toBe("msg_2")
  })

  it("drops a pending message older than the time limit", () => {
    const { store, controls } = setup()
    const now = Date.now()
    const clock = spyOn(Date, "now").mockReturnValue(now)
    controls.pendingMessage.set("dir/a", "msg_1")
    clock.mockReturnValue(now + PENDING_MESSAGE_TTL_MS + 1)
    expect(controls.pendingMessage.consume("dir/a")).toBeUndefined()
    expect(store.sessionView["dir/a"]?.pendingMessage).toBeUndefined()
    clock.mockRestore()
  })

  it("returns nothing for an unknown session", () => {
    expect(setup().controls.pendingMessage.consume("missing")).toBeUndefined()
  })
})

describe("view", () => {
  it("toggles the shared review panel and keeps the diff style", () => {
    createRoot((dispose) => {
      const { store, controls } = setup({ review: { diffStyle: "unified", panelOpened: false } })
      const panel = controls.view("dir/a").reviewPanel
      panel.toggle()
      expect(store.review).toEqual({ diffStyle: "unified", panelOpened: true })
      panel.open()
      expect(panel.opened()).toBe(true)
      panel.close()
      expect(store.review.panelOpened).toBe(false)
      dispose()
    })
  })

  it("records open review files only when they change", () => {
    createRoot((dispose) => {
      const { store, controls } = setup()
      const review = controls.view("dir/a").review
      review.setOpen(["a.ts"])
      const first = store.sessionView["dir/a"]?.reviewOpen
      review.setOpen(["a.ts"])
      expect(store.sessionView["dir/a"]?.reviewOpen).toBe(first)
      review.setOpen(["a.ts", "b.ts"])
      expect(review.open()).toEqual(["a.ts", "b.ts"])
      dispose()
    })
  })
})
