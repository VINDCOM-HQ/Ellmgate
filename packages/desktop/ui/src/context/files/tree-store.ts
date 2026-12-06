import { createStore, produce, reconcile } from "solid-js/store"
import type { WorkspaceEntry } from "@ellmgate-ai/sdk"

type DirectoryState = {
  expanded: boolean
  loaded?: boolean
  loading?: boolean
  error?: string
  children?: string[]
}

type TreeStoreOptions = {
  scope: () => string
  normalizeDir: (input: string) => string
  list: (input: string) => Promise<WorkspaceEntry[]>
  onError: (message: string) => void
}

type TreeState = {
  node: Record<string, WorkspaceEntry>
  dir: Record<string, DirectoryState>
}

const ROOT = ""

export function prunedNodePaths(input: {
  previous: readonly string[]
  next: ReadonlySet<string>
  nodes: Readonly<Record<string, WorkspaceEntry | undefined>>
}) {
  const gone = input.previous.filter((path) => !input.next.has(path))
  const goneDirs = gone.filter((path) => input.nodes[path]?.type === "directory").map((path) => `${path}/`)
  const nested = Object.keys(input.nodes).filter((key) => goneDirs.some((prefix) => key.startsWith(prefix)))
  return [...new Set([...gone, ...nested])]
}

export function createFileTreeStore(options: TreeStoreOptions) {
  const [tree, setTree] = createStore<TreeState>({ node: {}, dir: { [ROOT]: { expanded: true } } })
  const pending = new Map<string, Promise<void>>()

  const touchDir = (dir: string) => {
    if (!tree.dir[dir]) setTree("dir", dir, { expanded: false })
  }

  const patchDir = (dir: string, patch: Partial<DirectoryState>) =>
    setTree(
      "dir",
      dir,
      produce((draft) => void Object.assign(draft, patch)),
    )

  const applyListing = (dir: string, nodes: WorkspaceEntry[]) => {
    const nextPaths = nodes.map((node) => node.path)
    const doomed = prunedNodePaths({
      previous: tree.dir[dir]?.children ?? [],
      next: new Set(nextPaths),
      nodes: tree.node,
    })
    setTree(
      "node",
      produce((draft) => {
        doomed.forEach((path) => delete draft[path])
        nodes.forEach((node) => {
          draft[node.path] = node
        })
      }),
    )
    patchDir(dir, { loaded: true, loading: false, children: nextPaths })
  }

  const fetchDir = async (dir: string) => {
    const owner = options.scope()
    try {
      const nodes = await options.list(dir)
      if (options.scope() === owner) applyListing(dir, nodes)
    } catch (error) {
      if (options.scope() !== owner) return
      const message = error instanceof Error ? error.message : String(error)
      patchDir(dir, { loading: false, error: message })
      options.onError(message)
    }
  }

  const listDir = (input: string, opts?: { force?: boolean }) => {
    const dir = options.normalizeDir(input)
    touchDir(dir)
    if (!opts?.force && tree.dir[dir]?.loaded) return Promise.resolve()
    const running = pending.get(dir)
    if (running) return running
    patchDir(dir, { loading: true, error: undefined })
    const task = fetchDir(dir).finally(() => pending.delete(dir))
    pending.set(dir, task)
    return task
  }

  const setExpanded = (input: string, expanded: boolean) => {
    const dir = options.normalizeDir(input)
    touchDir(dir)
    setTree("dir", dir, "expanded", expanded)
    return dir
  }

  return {
    listDir,
    expandDir: (input: string) => void listDir(setExpanded(input, true)),
    collapseDir: (input: string) => void setExpanded(input, false),
    dirState: (input: string) => tree.dir[options.normalizeDir(input)],
    children: (input: string) =>
      (tree.dir[options.normalizeDir(input)]?.children ?? [])
        .map((path) => tree.node[path])
        .filter((node): node is WorkspaceEntry => !!node),
    node: (path: string) => tree.node[path],
    isLoaded: (path: string) => !!tree.dir[path]?.loaded,
    reset() {
      pending.clear()
      setTree("node", reconcile({}))
      setTree("dir", reconcile({ [ROOT]: { expanded: true } }))
    },
  }
}
