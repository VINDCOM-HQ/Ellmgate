import { Show, createSignal } from "solid-js"
import { createStore } from "solid-js/store"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { useModalStack } from "@ellmgate-ai/ui/providers/modal-stack"
import { Dialog } from "@ellmgate-ai/ui/overlays/dialog"
import { TextField } from "@ellmgate-ai/ui/controls/text-field"
import { fileNameOf } from "@ellmgate-ai/util/file-path"
import { useWorkspaceStore } from "@/context/workspace/workspace-store"
import { useLocale } from "@/context/locale/locale"
import { useWorkbench, type LocalProject } from "@/context/workbench/workbench"
import { ColorField } from "@/components/project-editor/color-field"
import { IconField } from "@/components/project-editor/icon-field"
import { draftFromProject, planProjectSave, type ProjectDraft } from "@/components/project-editor/submission"

function useProjectWriter(project: LocalProject, folderName: string) {
  const workspaces = useWorkspaceStore()
  const store = workspaces.project
  const projects = useWorkbench().projects
  return async (draft: ProjectDraft) => {
    const plan = planProjectSave(project, folderName, draft)
    if (plan.target === "local") {
      await projects.renameLocal(project.worktree, plan.name)
      store.meta(project.worktree, { icon: plan.icon, commands: plan.commands })
      return
    }
    const { target: _target, localIcon, workspaceId, ...fields } = plan
    await workspaces.client(project.worktree).updateWorkspace({ workspaceId, updateWorkspaceRequest: fields })
    store.icon(project.worktree, localIcon)
  }
}

export function ProjectEditorDialog(props: { project: LocalProject }) {
  const dialogs = useModalStack()
  const { t } = useLocale()
  const folderName = fileNameOf(props.project.worktree)
  const initial = draftFromProject(props.project, folderName)
  const [draft, setDraft] = createStore<ProjectDraft>({ ...initial })
  const [busy, setBusy] = createSignal(false)
  const write = useProjectWriter(props.project, folderName)
  const avatarName = () => draft.name || initial.name

  const onSubmit = async (event: SubmitEvent) => {
    event.preventDefault()
    setBusy(true)
    await write({ ...draft })
    setBusy(false)
    dialogs.dismiss()
  }

  return (
    <Dialog title={t("projectEdit.heading")} class="w-full max-w-[480px] mx-auto">
      <form class="flex flex-col gap-6 p-6 pt-0" onSubmit={(event) => void onSubmit(event)}>
        <div class="flex flex-col gap-4">
          <TextField
            autofocus
            type="text"
            label={t("projectEdit.name")}
            placeholder={folderName}
            value={draft.name}
            onChange={(name) => setDraft("name", name)}
          />
          <IconField
            inputId="icon-upload"
            label={t("projectEdit.icon")}
            imageAlt={t("projectEdit.icon.alt")}
            hints={[t("projectEdit.icon.hint"), t("projectEdit.icon.size")]}
            iconUrl={draft.iconUrl}
            fallbackName={avatarName()}
            color={draft.color}
            onIcon={(iconUrl) => setDraft("iconUrl", iconUrl)}
          />
          <Show when={draft.iconUrl === ""}>
            <ColorField
              label={t("projectEdit.colour")}
              selected={draft.color}
              fallbackName={avatarName()}
              describe={(color) => t("projectEdit.colour.pick", { color })}
              onPick={(color) => setDraft("color", color)}
            />
          </Show>
          <TextField
            multiline
            spellcheck={false}
            label={t("projectEdit.setupScript")}
            description={t("projectEdit.setupScript.hint")}
            placeholder={t("projectEdit.setupScript.example")}
            value={draft.startup}
            onChange={(startup) => setDraft("startup", startup)}
            class="w-full max-h-14 overflow-y-auto type-code-sm"
          />
        </div>
        <footer class="flex gap-2 justify-end">
          <Button type="button" look="quiet" size="lg" onClick={() => dialogs.dismiss()}>
            {t("shared.btn.cancel")}
          </Button>
          <Button type="submit" look="filled" size="lg" disabled={busy()}>
            {t(busy() ? "shared.state.saving" : "shared.btn.save")}
          </Button>
        </footer>
      </form>
    </Dialog>
  )
}
