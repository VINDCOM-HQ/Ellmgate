import { createStore } from "solid-js/store"
import { StoreScope, createStoredState } from "@/utils/stored-state"
import { workspaceKey } from "./helpers"

type LayoutPageState = {
  lastSession: Record<string, string>
  activeProject?: string
  activeWorkspace?: string
  workspaceOrder: Record<string, string[]>
  workspaceName: Record<string, string>
  workspaceBranchName: Record<string, Record<string, string>>
  workspaceExpanded: Record<string, boolean>
}

const blankPageState = (): LayoutPageState => ({
  lastSession: {},
  activeProject: undefined,
  activeWorkspace: undefined,
  workspaceOrder: {},
  workspaceName: {},
  workspaceBranchName: {},
  workspaceExpanded: {},
})

export function withEntry<V>(record: Record<string, V> | undefined, key: string, value: V): Record<string, V> {
  return { ...record, [key]: value }
}

export function createLayoutPageStore() {
  const target = StoreScope.app("layout.page")
  const [store, setStore, , ready] = createStoredState(target, createStore(blankPageState()))

  function setWorkspaceName(dir: string, label: string, project?: string, branch?: string) {
    setStore("workspaceName", (names) => withEntry(names, workspaceKey(dir), label))
    if (project && branch) {
      setStore("workspaceBranchName", (byProject) =>
        withEntry(byProject, project, withEntry(byProject?.[project], branch, label)),
      )
    }
  }

  return { store, setStore, ready, setWorkspaceName }
}

export type LayoutPageStore = ReturnType<typeof createLayoutPageStore>
