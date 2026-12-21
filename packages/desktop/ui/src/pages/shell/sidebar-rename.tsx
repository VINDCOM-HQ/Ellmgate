import { createStore } from "solid-js/store"
import { onCleanup } from "solid-js"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { TextField } from "@ellmgate-ai/ui/controls/text-field"
import { Dialog } from "@ellmgate-ai/ui/overlays/dialog"
import { useModalStack } from "@ellmgate-ai/ui/providers/modal-stack"
import { fileNameOf } from "@ellmgate-ai/util/file-path"
import type { AgentSession } from "@ellmgate-ai/sdk"
import { GLOBAL_PROJECT_ID, type LocalProject } from "@/context/workbench/projects"
import { useWorkbench } from "@/context/workbench/workbench"
import { useLocale } from "@/context/locale/locale"
import { useWorkspaceStore } from "@/context/workspace/workspace-store"
import { titleToCommit } from "@/pages/chat/use-title-editor"
import { displayName, errorMessage } from "./helpers"

function RenameDialog(props: {
  initial: string
  label: string
  save: (value: string) => Promise<void>
}) {
  const { t } = useLocale()
  const dialogs = useModalStack()
  const [state, setState] = createStore({ name: props.initial, busy: false, error: "" })
  const next = () => titleToCommit(state.name, props.initial)
  let mounted = true
  onCleanup(() => { mounted = false })

  async function submit(event: SubmitEvent) {
    event.preventDefault()
    const value = next()
    if (!value || state.busy) return
    setState({ busy: true, error: "" })
    try {
      await props.save(value)
      if (mounted) dialogs.dismiss()
    } catch (error) {
      if (mounted) setState("error", errorMessage(error, t("shared.state.requestFailed")))
    } finally {
      if (mounted) setState("busy", false)
    }
  }

  return (
    <Dialog title={t("shared.btn.rename")} class="w-full max-w-[400px]">
      <form class="flex flex-col gap-4 p-6 pt-0" onSubmit={(event) => void submit(event)}>
        <TextField
          autofocus
          label={props.label}
          required
          value={state.name}
          disabled={state.busy}
          onChange={(name) => setState({ name, error: "" })}
          error={state.error || undefined}
          validationState={state.error ? "invalid" : "valid"}
        />
        <footer class="flex justify-end gap-2">
          <Button type="button" look="quiet" disabled={state.busy} onClick={() => dialogs.dismiss()}>
            {t("shared.btn.cancel")}
          </Button>
          <Button type="submit" look="filled" disabled={state.busy || !next()}>
            {t(state.busy ? "shared.state.saving" : "shared.btn.save")}
          </Button>
        </footer>
      </form>
    </Dialog>
  )
}

export function useSidebarRename() {
  const dialogs = useModalStack()
  const workspaces = useWorkspaceStore()
  const projects = useWorkbench().projects
  const { t } = useLocale()

  const project = (item: LocalProject) => {
    const { id, worktree } = item
    dialogs.open(() => <RenameDialog
      initial={displayName(item)}
      label={t("projectEdit.name")}
      save={async (title) => {
        const name = title === fileNameOf(worktree) ? "" : title
        const client = workspaces.client(worktree)
        let workspace = id
        if (!workspace || workspace === GLOBAL_PROJECT_ID) {
          const result = await client.getCurrentWorkspace({ throwOnError: false })
          workspace = result.response?.status === 404 ? GLOBAL_PROJECT_ID : result.data?.data.id
        }
        if (!workspace) throw new Error(t("shared.state.requestFailed"))
        if (workspace === GLOBAL_PROJECT_ID) {
          if (workspaces.client(worktree) !== client) throw new Error(t("shared.state.requestFailed"))
          await projects.renameLocal(worktree, name)
          return
        }
        const { data } = await client.updateWorkspace({ workspaceId: workspace, updateWorkspaceRequest: { name } })
        if (data?.data.id !== workspace) throw new Error(t("shared.state.requestFailed"))
      }}
    />)
  }

  const chat = (item: AgentSession) => {
    const { id, workspacePath } = item
    dialogs.open(() => <RenameDialog
      initial={item.title}
      label={t("sidebar.chatName")}
      save={async (title) => {
        const { data } = await workspaces.client(workspacePath)
          .updateSession({ sessionId: id, updateSessionRequest: { title } })
        const renamed = data?.data
        if (!renamed || renamed.id !== id) throw new Error(t("shared.state.requestFailed"))
        const [, setWorkspace] = workspaces.child(workspacePath, { bootstrap: false })
        setWorkspace("session", (session) => session.id === id, "title", renamed.title)
      }}
    />)
  }

  return { project, chat }
}
