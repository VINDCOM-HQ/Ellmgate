import { createMemo, createSignal, onCleanup, Show } from "solid-js"
import { useLocation, useNavigate, useParams } from "@solidjs/router"
import { useModalStack } from "@ellmgate-ai/ui/providers/modal-stack"
import { Dialog } from "@ellmgate-ai/ui/overlays/dialog"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { matchItems } from "@ellmgate-ai/ui/primitives/list-model"
import { PickerList } from "@ellmgate-ai/ui/controls/picker-list"
import { toBase64Url } from "@ellmgate-ai/util/base64url"
import { useActions } from "@/context/actions/actions"
import { useFileStore } from "@/context/files/file-store"
import { useLocale } from "@/context/locale/locale"
import { useWorkbench } from "@/context/workbench/workbench"
import {
  commandEntry,
  fileEntry,
  paletteCommands,
  recentPaths,
  sessionEntry,
  sessionPath,
  shortlistCommands,
  topLevelFiles,
  uniqueBy,
  type PaletteEntry,
} from "@/components/command-palette/entries"
import { useWorkspaceSessionSearch } from "@/components/command-palette/workspace-sessions"
import { PaletteRow } from "@/components/command-palette/palette-rows"
import { CHAT_SEARCH_RESELECT, chatSearchHash } from "@/pages/chat/use-session-hash-scroll"

type PaletteMode = "all" | "files"

function useSessionScope() {
  const route = useParams()
  const panes = useWorkbench()
  const scope = createMemo(() => (route.id ? `${route.dir}/${route.id}` : `${route.dir}`))
  return {
    tabs: createMemo(() => panes.tabs(scope)),
  }
}

function useFileSources(tabs: () => ReturnType<ReturnType<typeof useWorkbench>["tabs"]>) {
  const files = useFileStore()
  const { t } = useLocale()
  const asFile = (path: string) => fileEntry(path, t("finder.section.files"))
  const recent = () => recentPaths(tabs().all(), tabs().active(), (tab) => files.pathFromTab(tab)).map(asFile)
  const browsable = () =>
    uniqueBy([...recent(), ...topLevelFiles(files.tree.children("")).map(asFile)], (entry) => entry.id)

  const initial = async () => {
    const rootLoaded = Boolean(files.tree.state("")?.loaded)
    const available = browsable()
    if (!rootLoaded && available.length === 0) {
      await files.tree.list("")
      return browsable()
    }
    if (!rootLoaded) void files.tree.list("")
    return available
  }

  const matching = async (query: string) => (await files.searchFiles(query)).map(asFile)

  return { asFile, recent, initial, matching }
}

function usePreviewGuard() {
  let revert: (() => void) | void = undefined
  let committed = false
  onCleanup(() => {
    if (!committed) revert?.()
  })
  return {
    preview: (entry: PaletteEntry | undefined) => {
      revert?.()
      revert = entry?.kind === "command" ? entry.option.onHighlight?.() : undefined
    },
    commit: () => {
      committed = true
      revert = undefined
    },
  }
}

export function PaletteDialog(props: { mode?: PaletteMode; onOpenFile?: (path: string) => void }) {
  const registry = useActions()
  const { t } = useLocale()
  const dialogs = useModalStack()
  const go = useNavigate()
  const route = useLocation()
  const scope = useSessionScope()
  const sources = useFileSources(scope.tabs)
  const sessionSearch = useWorkspaceSessionSearch()
  const guard = usePreviewGuard()
  const [grouped, setGrouped] = createSignal(false)
  const [hasMore, setHasMore] = createSignal(false)
  const [loadingMore, setLoadingMore] = createSignal(false)
  const [revision, setRevision] = createSignal(0)
  let activeQuery = ""

  const filesOnly = () => props.mode === "files"
  const commands = createMemo(() => (filesOnly() ? [] : paletteCommands(registry.options)))
  const asCommand = (option: Parameters<typeof commandEntry>[0]) => commandEntry(option, t("finder.section.commands"))

  const searchAll = async (query: string): Promise<PaletteEntry[]> => {
    const [fileHits, sessions] = await Promise.all([
      sources.matching(query).catch(() => []),
      sessionSearch.search(query),
    ])
    if (query === activeQuery) setHasMore(sessions.hasMore)
    const sessionGroup = t("run.group.chat")
    return [
      ...matchItems(commands().map(asCommand), query, ["title", "description", "category"]),
      ...sessions.hits.map((hit) => sessionEntry(hit, sessionGroup)),
      ...matchItems(fileHits, query, ["title", "category"]),
    ]
  }

  const resolve = async (typed: string): Promise<PaletteEntry[]> => {
    revision()
    const query = typed.trim()
    if (query !== activeQuery) setHasMore(false)
    activeQuery = query
    setGrouped(query !== "")
    if (filesOnly()) {
      const files = query ? await sources.matching(query) : await sources.initial()
      return matchItems(files, query, ["title", "category"])
    }
    if (query) return searchAll(query)
    sessionSearch.cancel()
    return [...shortlistCommands(commands()).map(asCommand), ...sources.recent()]
  }

  const loadMore = async () => {
    if (!hasMore() || loadingMore()) return
    const query = activeQuery
    setLoadingMore(true)
    try {
      await sessionSearch.more()
      if (query === activeQuery) setRevision((value) => value + 1)
    } finally {
      setLoadingMore(false)
    }
  }

  const activate = (entry: PaletteEntry | undefined) => {
    if (!entry) return
    guard.commit()
    dialogs.dismiss()
    if (entry.kind === "command") entry.option.onSelect?.("palette")
    else if (entry.kind === "session") {
      const path = sessionPath(entry.directory, entry.sessionId, toBase64Url)
      const hit = entry.textMatch
      const hash = hit ? chatSearchHash(hit.messageId, hit.blockId) : ""
      if (hit && path === route.pathname && hash === route.hash) {
        window.dispatchEvent(new Event(CHAT_SEARCH_RESELECT))
      } else {
        go(path + hash)
      }
    } else props.onOpenFile?.(entry.path)
  }

  return (
    <Dialog class="pt-3 pb-0 !max-h-[480px]" transition>
      <PickerList
        searchBar={{
          placeholder: t("finder.input"),
          autofocus: true,
          noGlyph: true,
        }}
        emptyText={t("finder.nothing")}
        loadingText={t("shared.state.loading")}
        items={resolve}
        keyOf={(entry) => entry.id}
        matchOn={false}
        footer={
          hasMore()
            ? {
                render: () => (
                  <Button size="sm" look="quiet" disabled={loadingMore()} onClick={() => void loadMore()}>
                    {t("projects.chats.more")}
                  </Button>
                ),
              }
            : undefined
        }
        groupOf={(entry) => (grouped() ? entry.category : "")}
        onHighlight={guard.preview}
        onChoose={activate}
      >
        {(entry) => <PaletteRow entry={entry} />}
      </PickerList>
    </Dialog>
  )
}
