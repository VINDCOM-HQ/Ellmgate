import { createMemo, type Accessor } from "solid-js"
import type { SetStoreFunction, Store } from "solid-js/store"
import {
  FILE_TREE_FALLBACK,
  PANEL_WIDTH,
  SESSION_WIDTH,
  type FileTreeState,
  type FileTreeTab,
  type ReviewDiffStyle,
  type SidebarTab,
  type WorkbenchState,
} from "./state"

type Workbench = { store: Store<WorkbenchState>; setStore: SetStoreFunction<WorkbenchState> }

type Visibility = {
  readonly opened: Accessor<boolean>
  readonly open: () => void
  readonly close: () => void
  readonly toggle: () => void
}

function visibility(shown: () => boolean, show: (next: boolean) => void, flipped = () => !shown()): Visibility {
  return {
    opened: createMemo(shown),
    open: () => show(true),
    close: () => show(false),
    toggle: () => show(flipped()),
  }
}

function sizing(current: () => number, apply: (width: number) => void) {
  return { width: createMemo(current), resize: apply }
}

function sidebarPanel({ store, setStore }: Workbench) {
  const expanded = (directory: string) =>
    store.sidebar.workspaces[directory] ?? store.sidebar.workspacesDefault ?? false
  const expand = (directory: string, value: boolean) => setStore("sidebar", "workspaces", directory, value)
  return {
    ...visibility(
      () => store.sidebar.opened,
      (next) => setStore("sidebar", "opened", next),
    ),
    ...sizing(
      () => store.sidebar.width,
      (width) => setStore("sidebar", "width", width),
    ),
    workspaces: (directory: string) => () => expanded(directory),
    setWorkspaces: expand,
    toggleWorkspaces: (directory: string) => expand(directory, !expanded(directory)),
    tab: createMemo<SidebarTab>(() => store.sidebar.tab ?? "chats"),
    setTab: (tab: SidebarTab) => setStore("sidebar", "tab", tab),
  }
}

function fileTreePanel({ store, setStore }: Workbench) {
  const patch = (change: Partial<FileTreeState>) =>
    setStore("fileTree", { ...(store.fileTree ?? FILE_TREE_FALLBACK), ...change })
  return {
    ...visibility(
      () => store.fileTree?.opened ?? true,
      (opened) => patch({ opened }),
      () => (store.fileTree ? !store.fileTree.opened : true),
    ),
    ...sizing(
      () => store.fileTree?.width ?? PANEL_WIDTH,
      (width) => patch({ width }),
    ),
    tab: createMemo<FileTreeTab>(() => store.fileTree?.tab ?? "changes"),
    setTab: (tab: FileTreeTab) => patch({ tab }),
  }
}

function reviewPanel({ store, setStore }: Workbench) {
  return {
    diffStyle: createMemo<ReviewDiffStyle>(() => store.review?.diffStyle ?? "split"),
    setDiffStyle: (diffStyle: ReviewDiffStyle) =>
      setStore("review", (current) => ({ ...(current ?? { panelOpened: true }), diffStyle })),
  }
}

function mobileSidebarPanel({ store, setStore }: Workbench) {
  const { opened, open, close, toggle } = visibility(
    () => store.mobileSidebar?.opened ?? false,
    (next) => setStore("mobileSidebar", "opened", next),
  )
  return { opened, show: open, hide: close, toggle }
}

function sessionPanel({ store, setStore }: Workbench) {
  return sizing(
    () => store.session?.width ?? SESSION_WIDTH,
    (width) => setStore("session", { width }),
  )
}

export function createPanelControls(workbench: Workbench) {
  return {
    sidebar: sidebarPanel(workbench),
    review: reviewPanel(workbench),
    fileTree: fileTreePanel(workbench),
    session: sessionPanel(workbench),
    mobileSidebar: mobileSidebarPanel(workbench),
  }
}
