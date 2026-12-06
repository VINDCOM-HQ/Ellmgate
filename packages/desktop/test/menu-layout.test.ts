import { describe, expect, it } from "bun:test"
import { BUG_REPORT_URL, DOCS_URL, menuLayout, type MenuActions, type MenuEntry } from "../src/shell/menu-layout"

function recordingActions(overrides: Partial<MenuActions> = {}) {
  const log: string[] = []
  const actions: MenuActions = {
    translate: (key) => `t:${key}`,
    command: (id) => log.push(`command:${id}`),
    browse: (url) => log.push(`browse:${url}`),
    checkForUpdates: () => log.push("updates"),
    updatesEnabled: false,
    reload: () => log.push("reload"),
    restart: () => log.push("restart"),
    ...overrides,
  }
  return { log, actions }
}

function labelled(entries: readonly MenuEntry[], label: string) {
  const found = entries.find((entry) => "label" in entry && entry.label === label)
  if (!found || !("label" in found)) throw new Error(`missing ${label}`)
  return found
}

describe("desktop menu layout", () => {
  it("orders the top-level menus", () => {
    const { actions } = recordingActions()
    expect(menuLayout(actions).map((section) => section.title)).toEqual([
      "Ellmgate",
      "t:desktop.menubar.file.title",
      "t:desktop.menubar.edit.title",
      "t:desktop.menubar.view.title",
      "t:desktop.menubar.help.title",
    ])
  })

  it("keeps accelerators and command ids", () => {
    const { actions, log } = recordingActions()
    const [, file, , view] = menuLayout(actions)
    const expectations: Array<[readonly MenuEntry[], string, string | undefined, string]> = [
      [file.entries, "t:desktop.menubar.file.startSession", "Shift+Cmd+S", "command:chat:start"],
      [file.entries, "t:desktop.menubar.file.openProject", "Cmd+O", "command:project:browse"],
      [file.entries, "t:desktop.menubar.file.browseShared", undefined, "command:share:browse"],
      [view.entries, "t:desktop.menubar.view.sidebar", "Cmd+B", "command:layout:sidebar"],
      [view.entries, "t:desktop.menubar.view.filePanel", undefined, "command:files:tree"],
      [view.entries, "t:desktop.menubar.view.goBack", undefined, "command:basic.goBack"],
      [view.entries, "t:desktop.menubar.view.goForward", undefined, "command:basic.goForward"],
      [view.entries, "t:desktop.menubar.view.sessionAbove", "Option+ArrowUp", "command:chat:prev"],
      [view.entries, "t:desktop.menubar.view.sessionBelow", "Option+ArrowDown", "command:chat:next"],
    ]
    for (const [entries, label, shortcut, effect] of expectations) {
      const entry = labelled(entries, label)
      expect(entry.shortcut).toBe(shortcut)
      entry.run()
      expect(log.at(-1)).toBe(effect)
    }
  })

  it("has no terminal toggle", () => {
    const { actions } = recordingActions()
    const labels = menuLayout(actions).flatMap((section) =>
      section.entries.flatMap((entry) => ("label" in entry ? [entry.label] : [])),
    )
    expect(labels.some((label) => label.toLowerCase().includes("terminal"))).toBe(false)
  })

  it("wires the app menu, edit items and help links", () => {
    const { actions, log } = recordingActions({ updatesEnabled: true })
    const [app, , edit, , help] = menuLayout(actions)
    expect(labelled(app.entries, "t:desktop.menubar.app.checkUpdates").enabled).toBe(true)
    labelled(app.entries, "t:desktop.menubar.app.reloadInterface").run()
    labelled(app.entries, "t:desktop.menubar.app.restart").run()
    labelled(help.entries, "t:desktop.menubar.help.userGuide").run()
    labelled(help.entries, "t:desktop.menubar.help.reportProblem").run()
    expect(log).toEqual(["reload", "restart", `browse:${DOCS_URL}`, `browse:${BUG_REPORT_URL}`])
    expect(edit.entries.map((entry) => ("native" in entry ? entry.native : ""))).toEqual([
      "Undo",
      "Redo",
      "Separator",
      "Cut",
      "Copy",
      "Paste",
      "SelectAll",
    ])
  })
})
