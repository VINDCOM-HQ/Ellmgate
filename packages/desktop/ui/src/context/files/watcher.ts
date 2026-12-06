import type { EventFrame, WorkspaceEntry } from "@ellmgate-ai/sdk"

type WatcherOps = {
  normalize: (input: string) => string
  hasFile: (path: string) => boolean
  loadFile: (path: string) => void
  node: (path: string) => WorkspaceEntry | undefined
  isDirLoaded: (path: string) => boolean
  refreshDir: (path: string) => void
}

type FileChange = { path: string; kind: "added" | "changed" | "removed" }

function readChange(frame: EventFrame): FileChange | undefined {
  if (frame.event !== "workspace.file.changed") return undefined
  if (!frame.data.path) return undefined
  return { path: frame.data.path, kind: frame.data.change }
}

export function parentDirectory(path: string) {
  const cut = path.lastIndexOf("/")
  return cut < 0 ? "" : path.slice(0, cut)
}

function directoryToRefresh(path: string, kind: FileChange["kind"], ops: WatcherOps) {
  if (kind === "added" || kind === "removed") return parentDirectory(path)
  if (path === "") return ""
  return ops.node(path)?.type === "directory" ? path : undefined
}

export function invalidateFromWatcher(frame: EventFrame, ops: WatcherOps) {
  const change = readChange(frame)
  if (!change) return
  const path = ops.normalize(change.path)
  if (!path || path.startsWith(".git/")) return
  if (ops.hasFile(path)) ops.loadFile(path)
  const dir = directoryToRefresh(path, change.kind, ops)
  if (dir !== undefined && ops.isDirLoaded(dir)) ops.refreshDir(dir)
}
