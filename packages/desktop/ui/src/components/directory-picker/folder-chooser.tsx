import { createMemo, createResource, createSignal } from "solid-js"
import { useModalStack } from "@ellmgate-ai/ui/providers/modal-stack"
import { Dialog } from "@ellmgate-ai/ui/overlays/dialog"
import { FileGlyph } from "@ellmgate-ai/ui/files/file-glyph"
import { PickerList, type PickerHandle } from "@ellmgate-ai/ui/controls/picker-list"
import { parentDirOf, fileNameOf } from "@ellmgate-ai/util/file-path"
import { useEngineClient } from "@/context/engine/engine-client"
import { useWorkspaceStore } from "@/context/workspace/workspace-store"
import { useLocale } from "@/context/locale/locale"
import { displayPath, sanitizeQuery, searchText, stripTrailingSlash } from "@/components/directory-picker/paths"
import { cachedChildren, searchDirectories, type DirectorySource } from "@/components/directory-picker/search"

type FolderChooserProps = {
  title?: string
  multiple?: boolean
  onSelect(result: string | string[] | null): void
}

type DirectoryOption = { absolute: string; search: string }

function useDirectorySource(): DirectorySource {
  const engine = useEngineClient()
  const at = (directory: string) => engine.forWorkspace(directory)
  const children = cachedChildren(async (directory) => {
    const response = await at(directory)
      .listWorkspaceEntries({ path: "" })
      .catch(() => undefined)
    return (response?.data?.data ?? [])
      .filter((entry) => entry.type === "directory")
      .map((entry) => ({ name: entry.name, absolute: stripTrailingSlash(entry.absolutePath) }))
  })
  const find = async (directory: string, query: string) => {
    const response = await at(directory)
      .searchWorkspaceFiles({ query, kind: "directory", limit: 50 })
      .catch(() => undefined)
    return response?.data?.data ?? []
  }
  return { children, find }
}

function DirectoryLabel(props: { absolute: string; shown: string }) {
  const isHome = () => props.shown === "~"
  return (
    <div class="flex items-center gap-3 w-full min-w-0 rounded-md">
      <FileGlyph path={props.absolute} folder class="size-4 shrink-0" />
      <div class="flex items-center min-w-0 type-body">
        <span class="min-w-0 truncate text-muted-foreground">{isHome() ? "" : parentDirOf(props.shown)}</span>
        <span class="whitespace-nowrap text-foreground">{isHome() ? "~" : fileNameOf(props.shown)}</span>
        <span class="whitespace-nowrap text-muted-foreground">/</span>
      </div>
    </div>
  )
}

export function FolderChooserDialog(props: FolderChooserProps) {
  const { t } = useLocale()
  const source = useDirectorySource()
  const workspaceStore = useWorkspaceStore()
  const [typed, setTyped] = createSignal("")
  const client = useEngineClient().client
  const dialog = useModalStack()
  const handle: { list?: PickerHandle } = {}

  const knownPaths = () => workspaceStore.data.path
  const [serverPaths] = createResource(
    () => (knownPaths().homePath || knownPaths().workspacePath ? undefined : true),
    async () => (await client.getWorkspacePaths().catch(() => undefined))?.data?.data,
  )

  const home = createMemo(() => knownPaths().homePath || serverPaths()?.homePath || "")
  const startDir = createMemo(
    () =>
      knownPaths().homePath || knownPaths().workspacePath || serverPaths()?.homePath || serverPaths()?.workspacePath,
  )

  const items = async (value: string): Promise<DirectoryOption[]> => {
    const found = await searchDirectories(source, { query: sanitizeQuery(value), start: startDir(), home: home() })
    return found.map((absolute) => {
      const full = stripTrailingSlash(absolute)
      return { absolute: full, search: searchText(full, home()) }
    })
  }

  const complete = (event: KeyboardEvent, option: DirectoryOption | undefined) => {
    if (event.key !== "Tab" || event.shiftKey || !option) return
    event.preventDefault()
    event.stopPropagation()
    const shown = displayPath(option.absolute, typed(), home())
    handle.list?.setQuery(shown.endsWith("/") ? shown : `${shown}/`)
  }

  const choose = (option: DirectoryOption | undefined) => {
    if (!option) return
    props.onSelect(props.multiple ? [option.absolute] : option.absolute)
    dialog.dismiss()
  }

  return (
    <Dialog title={props.title ?? t("run.project.pick")}>
      <PickerList
        searchBar={{ placeholder: t("folders.filter"), autofocus: true }}
        emptyText={t("folders.none")}
        loadingText={t("shared.state.loading")}
        items={items}
        keyOf={(option) => option.absolute}
        matchOn={["search"]}
        ref={(list) => {
          handle.list = list
        }}
        onQueryChange={(value) => setTyped(sanitizeQuery(value))}
        onRowKey={complete}
        onChoose={choose}
      >
        {(option) => (
          <DirectoryLabel absolute={option.absolute} shown={displayPath(option.absolute, typed(), home())} />
        )}
      </PickerList>
    </Dialog>
  )
}
