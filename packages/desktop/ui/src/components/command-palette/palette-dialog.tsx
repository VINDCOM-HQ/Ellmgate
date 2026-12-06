import { createMemo, createSignal, onCleanup } from "solid-js"
import { useNavigate, useParams } from "@solidjs/router"
import { useModalStack } from "@ellmgate-ai/ui/providers/modal-stack"
import { Dialog } from "@ellmgate-ai/ui/overlays/dialog"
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
  const scope = useSessionScope()
  const sources = useFileSources(scope.tabs)
  const sessionSearch = useWorkspaceSessionSearch()
  const guard = usePreviewGuard()
  const [grouped, setGrouped] = createSignal(false)

  const filesOnly = () => props.mode === "files"
  const commands = createMemo(() => (filesOnly() ? [] : paletteCommands(registry.options)))
  const asCommand = (option: Parameters<typeof commandEntry>[0]) => commandEntry(option, t("finder.section.commands"))

  const searchAll = async (query: string): Promise<PaletteEntry[]> => {
    const [fileHits, sessionHits] = await Promise.all([sources.matching(query), sessionSearch(query)])
    const sessionGroup = t("run.group.chat")
    return [...commands().map(asCommand), ...sessionHits.map((hit) => sessionEntry(hit, sessionGroup)), ...fileHits]
  }

  const resolve = async (typed: string): Promise<PaletteEntry[]> => {
    const query = typed.trim()
    setGrouped(query !== "")
    if (filesOnly()) return query ? sources.matching(query) : sources.initial()
    if (query) return searchAll(query)
    return [...shortlistCommands(commands()).map(asCommand), ...sources.recent()]
  }

  const activate = (entry: PaletteEntry | undefined) => {
    if (!entry) return
    guard.commit()
    dialogs.dismiss()
    if (entry.kind === "command") entry.option.onSelect?.("palette")
    else if (entry.kind === "session") go(sessionPath(entry.directory, entry.sessionId, toBase64Url))
    else props.onOpenFile?.(entry.path)
  }

  return (
    <Dialog class="pt-3 pb-0 !max-h-[480px]" transition>
      <PickerList
        searchBar={{
          placeholder: t(filesOnly() ? "header.findFile" : "finder.input"),
          autofocus: true,
          noGlyph: true,
        }}
        emptyText={t("finder.nothing")}
        loadingText={t("shared.state.loading")}
        items={resolve}
        keyOf={(entry) => entry.id}
        matchOn={["title", "description", "category"]}
        groupOf={(entry) => (grouped() ? entry.category : "")}
        onHighlight={guard.preview}
        onChoose={activate}
      >
        {(entry) => <PaletteRow entry={entry} />}
      </PickerList>
    </Dialog>
  )
}
