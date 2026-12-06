import { describe, expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { createStore } from "solid-js/store"
import { createPanelControls } from "./panels"
import { FILE_TREE_FALLBACK, PANEL_WIDTH, SESSION_WIDTH, initialWorkbenchState, type WorkbenchState } from "./state"

function withPanels(
  seed: Partial<WorkbenchState>,
  run: (state: WorkbenchState, panels: ReturnType<typeof createPanelControls>) => void,
) {
  createRoot((dispose) => {
    const [store, setStore] = createStore<WorkbenchState>({ ...initialWorkbenchState(), ...seed })
    run(store, createPanelControls({ store, setStore }))
    dispose()
  })
}

describe("review panel controls", () => {
  test("changing the diff style keeps whether the panel was open", () => {
    withPanels({ review: { diffStyle: "split", panelOpened: false } }, (state, panels) => {
      panels.review.setDiffStyle("unified")
      expect(state.review).toEqual({ diffStyle: "unified", panelOpened: false })
      expect(panels.review.diffStyle()).toBe("unified")
    })
  })

  test("a stored layout without a review slice gains one that is open", () => {
    const missing = { review: undefined } as unknown as Partial<WorkbenchState>
    withPanels(missing, (state, panels) => {
      expect(panels.review.diffStyle()).toBe("split")
      panels.review.setDiffStyle("unified")
      expect(state.review).toEqual({ diffStyle: "unified", panelOpened: true })
    })
  })
})

describe("sidebar and file tree controls", () => {
  test("the sidebar opens, closes, toggles and remembers each workspace group", () => {
    withPanels({}, (state, panels) => {
      panels.sidebar.close()
      expect(panels.sidebar.opened()).toBe(false)
      panels.sidebar.toggle()
      expect(state.sidebar.opened).toBe(true)
      panels.sidebar.resize(410)
      expect(panels.sidebar.width()).toBe(410)
      expect(panels.sidebar.workspaces("/repo")()).toBe(false)
      panels.sidebar.toggleWorkspaces("/repo")
      expect(state.sidebar.workspaces["/repo"]).toBe(true)
      panels.sidebar.setTab("projects")
      expect(panels.sidebar.tab()).toBe("projects")
    })
  })

  test("a missing file tree slice reads as open and is rebuilt from the fallback on write", () => {
    const missing = { fileTree: undefined } as unknown as Partial<WorkbenchState>
    withPanels(missing, (state, panels) => {
      expect(panels.fileTree.opened()).toBe(true)
      expect(panels.fileTree.width()).toBe(PANEL_WIDTH)
      panels.fileTree.toggle()
      expect(state.fileTree).toEqual({ ...FILE_TREE_FALLBACK, opened: true })
      panels.fileTree.toggle()
      expect(state.fileTree.opened).toBe(false)
      panels.fileTree.setTab("all")
      expect(state.fileTree).toEqual({ opened: false, width: PANEL_WIDTH, tab: "all" })
    })
  })

  test("the mobile sidebar and session width follow their own slices", () => {
    withPanels({}, (state, panels) => {
      panels.mobileSidebar.show()
      expect(panels.mobileSidebar.opened()).toBe(true)
      panels.mobileSidebar.toggle()
      expect(state.mobileSidebar.opened).toBe(false)
      expect(panels.session.width()).toBe(SESSION_WIDTH)
      panels.session.resize(720)
      expect(state.session.width).toBe(720)
    })
  })
})
