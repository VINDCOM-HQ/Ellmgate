export type NativeItem =
  | "About"
  | "Separator"
  | "Hide"
  | "HideOthers"
  | "ShowAll"
  | "Quit"
  | "CloseWindow"
  | "Undo"
  | "Redo"
  | "Cut"
  | "Copy"
  | "Paste"
  | "SelectAll"

export type MenuEntry =
  | { readonly native: NativeItem }
  | { readonly label: string; readonly run: () => unknown; readonly shortcut?: string; readonly enabled?: boolean }

export type MenuLabelKey =
  | "desktop.menubar.app.checkUpdates"
  | "desktop.menubar.app.reloadInterface"
  | "desktop.menubar.app.restart"
  | "desktop.menubar.file.title"
  | "desktop.menubar.file.startSession"
  | "desktop.menubar.file.openProject"
  | "desktop.menubar.file.browseShared"
  | "desktop.menubar.edit.title"
  | "desktop.menubar.view.title"
  | "desktop.menubar.view.sidebar"
  | "desktop.menubar.view.filePanel"
  | "desktop.menubar.view.goBack"
  | "desktop.menubar.view.goForward"
  | "desktop.menubar.view.sessionAbove"
  | "desktop.menubar.view.sessionBelow"
  | "desktop.menubar.help.title"
  | "desktop.menubar.help.userGuide"
  | "desktop.menubar.help.discussions"
  | "desktop.menubar.help.suggest"
  | "desktop.menubar.help.reportProblem"

export type MenuSection = { readonly title: string; readonly entries: readonly MenuEntry[] }

export type MenuActions = {
  translate: (key: MenuLabelKey) => string
  command: (id: string) => void
  browse: (url: string) => unknown
  checkForUpdates: () => unknown
  updatesEnabled: boolean
  reload: () => unknown
  restart: () => unknown
}

const REPO = "https://github.com/VINDCOM-HQ/ellmgate"
export const DOCS_URL = "https://docs.ellmgate.ai"
export const DISCUSSIONS_URL = `${REPO}/discussions`
export const FEATURE_REQUEST_URL = `${REPO}/issues/new?template=feature_request.yml`
export const BUG_REPORT_URL = `${REPO}/issues/new?template=bug_report.yml`

const divider: MenuEntry = { native: "Separator" }
const natives = (...items: NativeItem[]): MenuEntry[] => items.map((native) => ({ native }))

function appSection(a: MenuActions): MenuSection {
  return {
    title: "Ellmgate",
    entries: [
      { native: "About" },
      { label: a.translate("desktop.menubar.app.checkUpdates"), run: a.checkForUpdates, enabled: a.updatesEnabled },
      { label: a.translate("desktop.menubar.app.reloadInterface"), run: a.reload },
      { label: a.translate("desktop.menubar.app.restart"), run: a.restart },
      divider,
      ...natives("Hide", "HideOthers", "ShowAll"),
      divider,
      { native: "Quit" },
    ],
  }
}

function fileSection(a: MenuActions): MenuSection {
  return {
    title: a.translate("desktop.menubar.file.title"),
    entries: [
      {
        label: a.translate("desktop.menubar.file.startSession"),
        shortcut: "Shift+Cmd+S",
        run: () => a.command("chat:start"),
      },
      {
        label: a.translate("desktop.menubar.file.openProject"),
        shortcut: "Cmd+O",
        run: () => a.command("project:browse"),
      },
      { label: a.translate("desktop.menubar.file.browseShared"), run: () => a.command("share:browse") },
      divider,
      { native: "CloseWindow" },
    ],
  }
}

function editSection(a: MenuActions): MenuSection {
  return {
    title: a.translate("desktop.menubar.edit.title"),
    entries: [...natives("Undo", "Redo"), divider, ...natives("Cut", "Copy", "Paste", "SelectAll")],
  }
}

function viewSection(a: MenuActions): MenuSection {
  const go = (key: MenuLabelKey, id: string, shortcut?: string): MenuEntry => ({
    label: a.translate(key),
    run: () => a.command(id),
    shortcut,
  })
  return {
    title: a.translate("desktop.menubar.view.title"),
    entries: [
      go("desktop.menubar.view.sidebar", "layout:sidebar", "Cmd+B"),
      go("desktop.menubar.view.filePanel", "files:tree"),
      divider,
      go("desktop.menubar.view.goBack", "basic.goBack"),
      go("desktop.menubar.view.goForward", "basic.goForward"),
      divider,
      go("desktop.menubar.view.sessionAbove", "chat:prev", "Option+ArrowUp"),
      go("desktop.menubar.view.sessionBelow", "chat:next", "Option+ArrowDown"),
    ],
  }
}

function helpSection(a: MenuActions): MenuSection {
  const link = (key: MenuLabelKey, url: string): MenuEntry => ({ label: a.translate(key), run: () => a.browse(url) })
  return {
    title: a.translate("desktop.menubar.help.title"),
    entries: [
      link("desktop.menubar.help.userGuide", DOCS_URL),
      link("desktop.menubar.help.discussions", DISCUSSIONS_URL),
      divider,
      link("desktop.menubar.help.suggest", FEATURE_REQUEST_URL),
      link("desktop.menubar.help.reportProblem", BUG_REPORT_URL),
    ],
  }
}

export function menuLayout(actions: MenuActions): MenuSection[] {
  return [appSection(actions), fileSection(actions), editSection(actions), viewSection(actions), helpSection(actions)]
}
