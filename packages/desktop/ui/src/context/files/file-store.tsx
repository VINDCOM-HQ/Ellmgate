import { batch, createEffect, createMemo, onCleanup } from "solid-js"
import { createStore, produce, reconcile } from "solid-js/store"
import { defineScopedContext } from "@ellmgate-ai/ui/providers/scoped-context"
import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import { useParams } from "@solidjs/router"
import { fileNameOf } from "@ellmgate-ai/util/file-path"
import { useDirectoryClient } from "../engine/directory-client"
import { useConversations } from "../conversation/conversation-store"
import { useLocale } from "@/context/locale/locale"
import { createPathHelpers } from "./path"
import { approxBytes, evictContentLru, hasFileContent, resetFileContentLru, touchFileContent } from "./content-cache"
import { createFileViewCache } from "./view-cache"
import { createFileTreeStore } from "./tree-store"
import { invalidateFromWatcher } from "./watcher"
import type { FileState, SelectedLineRange } from "./types"

export type { FileSelection, SelectedLineRange, FileViewState, FileState } from "./types"
export { selectionFromLines } from "./types"
export {
  evictContentLru,
  getFileContentBytesTotal,
  getFileContentEntryCount,
  removeFileContentBytes,
  resetFileContentLru,
  setFileContentBytes,
  touchFileContent,
} from "./content-cache"

const describeError = (error: unknown) => (error instanceof Error ? error.message : String(error))

function createFiles() {
  const dirClient = useDirectoryClient()
  useConversations()
  const params = useParams()
  const i18n = useLocale()

  const activeDir = createMemo(() => dirClient.directory)
  const paths = createPathHelpers(activeDir)
  const reads = new Map<string, Promise<void>>()
  const [files, setFiles] = createStore<{ file: Record<string, FileState> }>({ file: {} })

  const patchFile = (file: string, patch: Partial<FileState>) =>
    setFiles(
      "file",
      file,
      produce((draft) => void Object.assign(draft, patch)),
    )

  const tree = createFileTreeStore({
    scope: activeDir,
    normalizeDir: paths.normalizeDir,
    list: (dir) => dirClient.client.listWorkspaceEntries({ path: dir }).then((response) => response.data?.data ?? []),
    onError: (description) => showToast({ tone: "error", title: i18n.t("files.fail.list"), description }),
  })

  const releaseContent = (keep?: Set<string>) =>
    evictContentLru(keep, (target) => {
      if (files.file[target]) patchFile(target, { content: undefined, loaded: false })
    })

  createEffect(() => {
    activeDir()
    reads.clear()
    resetFileContentLru()
    batch(() => {
      setFiles("file", reconcile({}))
      tree.reset()
    })
  })

  const views = createFileViewCache()
  const view = createMemo(() => views.load(activeDir(), params.id))

  const register = (file: string) => {
    if (file && !files.file[file]) setFiles("file", file, { path: file, name: fileNameOf(file) })
  }

  const storeContent = (file: string, content: FileState["content"]) => {
    patchFile(file, { loaded: true, loading: false, content })
    if (!content) return
    touchFileContent(file, approxBytes(content))
    releaseContent(new Set([file]))
  }

  const reportReadFailure = (file: string, error: unknown) => {
    const description = describeError(error)
    patchFile(file, { loading: false, error: description })
    showToast({ tone: "error", title: i18n.t("files.fail.read"), description })
  }

  const fetchFile = async (file: string, origin: string) => {
    const moved = () => activeDir() !== origin
    try {
      const response = await dirClient.client.readWorkspaceFile({ path: file })
      if (!moved()) storeContent(file, response.data?.data)
    } catch (error) {
      if (!moved()) reportReadFailure(file, error)
    }
  }

  const load = (input: string, options?: { force?: boolean }) => {
    const file = paths.normalize(input)
    if (!file) return Promise.resolve()
    const origin = activeDir()
    const readKey = `${origin}\n${file}`
    register(file)
    if (!options?.force && files.file[file]?.loaded) return Promise.resolve()
    const pending = reads.get(readKey)
    if (pending) return pending
    patchFile(file, { loading: true, error: undefined })
    const task = fetchFile(file, origin).finally(() => reads.delete(readKey))
    reads.set(readKey, task)
    return task
  }

  const peek = (input: string) => {
    const file = paths.normalize(input)
    const entry = files.file[file]
    if (entry?.content) touchFileContent(file, hasFileContent(file) ? undefined : approxBytes(entry.content))
    return entry
  }

  const findPaths = (query: string, includeDirs: boolean, signal?: AbortSignal) =>
    dirClient.client.searchWorkspaceFiles({ query, kind: includeDirs ? "any" : "file" }, { signal }).then(
      (response) => (response.data?.data ?? []).map(paths.normalize),
      () => [],
    )

  const stopWatching = dirClient.event.listen((message) =>
    invalidateFromWatcher(message.details, {
      normalize: paths.normalize,
      hasFile: (file) => !!files.file[file],
      loadFile: (file) => void load(file, { force: true }),
      node: tree.node,
      isDirLoaded: tree.isLoaded,
      refreshDir: (dir) => void tree.listDir(dir, { force: true }),
    }),
  )

  onCleanup(() => {
    stopWatching()
    views.clear()
  })

  const inView =
    <T,>(read: (path: string) => T) =>
    (input: string) =>
      read(paths.normalize(input))

  return {
    ready: () => view().ready(),
    normalize: paths.normalize,
    tab: paths.tab,
    pathFromTab: paths.pathFromTab,
    tree: {
      list: tree.listDir,
      refresh: (input: string) => tree.listDir(input, { force: true }),
      state: tree.dirState,
      children: tree.children,
      expand: tree.expandDir,
      collapse: tree.collapseDir,
      toggle: (input: string) => (tree.dirState(input)?.expanded ? tree.collapseDir(input) : tree.expandDir(input)),
    },
    get: peek,
    load,
    scrollTop: inView((path) => view().scrollTop(path)),
    scrollLeft: inView((path) => view().scrollLeft(path)),
    selectedLines: inView((path) => view().selectedLines(path)),
    setScrollTop: (input: string, top: number) => view().setScrollTop(paths.normalize(input), top),
    setScrollLeft: (input: string, left: number) => view().setScrollLeft(paths.normalize(input), left),
    setSelectedLines: (input: string, range: SelectedLineRange | null) =>
      view().setSelectedLines(paths.normalize(input), range),
    searchFiles: (query: string) => findPaths(query, false),
    searchFilesAndDirectories: (query: string, signal?: AbortSignal) => findPaths(query, true, signal),
  }
}

const fileStoreContext = defineScopedContext({ label: "FileStore", holdUntilReady: false, build: createFiles })

export const useFileStore = fileStoreContext.use
export const useOptionalFileStore = fileStoreContext.useMaybe
export const FileStoreProvider = fileStoreContext.Provider
