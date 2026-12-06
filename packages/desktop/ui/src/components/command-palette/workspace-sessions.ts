import { createMemo } from "solid-js"
import { useParams } from "@solidjs/router"
import { fileNameOf } from "@ellmgate-ai/util/file-path"
import { useEngineClient } from "@/context/engine/engine-client"
import { useWorkspaceStore } from "@/context/workspace/workspace-store"
import { useLocale } from "@/context/locale/locale"
import { useWorkbench } from "@/context/workbench/workbench"
import { tryDecodeBase64 } from "@/utils/safe-base64"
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
    return here ? projects.list().find((p) => p.worktree === here || p.sandboxPaths?.includes(here)) : undefined
  })

  const label = (workspace: string) => {
    const [child] = synced.child(workspace, { bootstrap: false })
    const isPrimary = workspace === owner()?.worktree
    const prefix = t(isPrimary ? "worktrees.kind.local" : "worktrees.kind.sandbox")
    const suffix = child.repo?.branch ?? fileNameOf(workspace)
    return `${prefix} : ${suffix || abbreviateHome(workspace, synced.data.path.homePath)}`
  }

  const fetchRoots = async (workspace: string) => {
    const { data } = await synced.client(workspace).listSessions({ rootsOnly: true })
    const untitled = t("chats.untitled")
    return (data?.data ?? []).flatMap((entry) =>
      entry?.id
        ? [
            {
              id: entry.id,
              title: entry.title ?? untitled,
              archived: entry.archivedAt,
              updated: entry.updatedAt,
            },
          ]
        : [],
    )
  }

  return createSessionSearch({
    directories: () => workspaceDirectories(root(), owner()),
    describe: label,
    list: fetchRoots,
  })
}
