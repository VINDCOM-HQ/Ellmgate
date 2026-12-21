import { createMemo, onCleanup } from "solid-js"
import { useParams } from "@solidjs/router"
import { fileNameOf } from "@ellmgate-ai/util/file-path"
import { useEngineClient } from "@/context/engine/engine-client"
import { useWorkspaceStore } from "@/context/workspace/workspace-store"
import { useLocale } from "@/context/locale/locale"
import { useWorkbench } from "@/context/workbench/workbench"
import { tryDecodeBase64 } from "@/utils/safe-base64"
import { projectChatPath } from "@/pages/shell/helpers"
import { workspaceDirectories } from "./entries"
import { createSessionSearch } from "./session-search"

function abbreviateHome(path: string, home: string | undefined) {
  return home ? path.replace(home, "~") : path
}

export function useWorkspaceSessionSearch() {
  const route = useParams()
  const { projects } = useWorkbench()
  const { t } = useLocale()
  const engine = useEngineClient()
  const synced = useWorkspaceStore()

  const root = createMemo(() => tryDecodeBase64(route.dir) ?? "")
  const owner = createMemo(() => {
    const here = root()
    return here
      ? projects
          .list()
          .find(
            (p) =>
              projectChatPath(p.worktree) === projectChatPath(here) ||
              p.sandboxPaths?.some((path) => projectChatPath(path) === projectChatPath(here)),
          )
      : undefined
  })

  const label = (workspace: string) => {
    const [child] = synced.child(workspace, { bootstrap: false })
    const isPrimary = workspace === owner()?.worktree
    const prefix = t(isPrimary ? "worktrees.kind.local" : "worktrees.kind.sandbox")
    const suffix = child.repo?.branch ?? fileNameOf(workspace)
    return `${prefix} · ${suffix || abbreviateHome(workspace, synced.data.path.homePath)}`
  }

  const directories = createMemo(() => {
    const indexed = new Map<string, string>()
    for (const directory of workspaceDirectories(root(), owner())) {
      const key = projectChatPath(directory)
      if (!indexed.has(key)) indexed.set(key, directory)
    }
    return indexed
  })

  const search = createSessionSearch({
    root: () => owner()?.worktree ?? root(),
    describe: label,
    directoryFor: (path) => directories().get(projectChatPath(path)),
    untitled: () => t("chats.untitled"),
    fetch: async (workspace, request, signal) =>
      (await engine.forWorkspace(workspace).searchSessions({ sessionSearchRequest: request }, { signal })).data,
  })
  onCleanup(search.cancel)
  return search
}
