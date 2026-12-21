import type { AgentSession } from "@ellmgate-ai/sdk"
import { toBase64Url } from "@ellmgate-ai/util/base64url"
import type { useModalStack } from "@ellmgate-ai/ui/providers/modal-stack"
import { FolderChooserDialog } from "@/components/directory-picker/folder-chooser"
import type { useWorkbench } from "@/context/workbench/workbench"
import type { useLocale } from "@/context/locale/locale"
import type { useHost } from "@/context/host/host-bridge"
import type { useEngineConnection } from "@/context/engine/engine-connection"

type NavigationDeps = {
  workbench: ReturnType<typeof useWorkbench>
  engineLink: ReturnType<typeof useEngineConnection>
  hostBridge: ReturnType<typeof useHost>
  dialog: ReturnType<typeof useModalStack>
  i18n: ReturnType<typeof useLocale>
  navigate: (href: string) => void
  lastSession: (directory: string) => string | undefined
  currentProject: () => string | undefined
  resetHover: () => void
}

export type PickedDirectories = string | string[] | null

export function projectHref(directory: string, session?: string) {
  const base = `/${toBase64Url(directory)}/session`
  return session ? `${base}/${session}` : base
}

export function createProjectNavigation(deps: NavigationDeps) {
  const { workbench, engineLink } = deps

  const goToProject = (directory: string | undefined, options?: { newSession?: boolean; keepSidebar?: boolean }) => {
    if (!directory) return
    deps.resetHover()
    engineLink.projects.touch(directory)
    deps.navigate(projectHref(directory, options?.newSession ? undefined : deps.lastSession(directory)))
    if (!options?.keepSidebar) workbench.mobileSidebar.hide()
  }

  const goToSession = (session: AgentSession | undefined) => {
    if (!session) return
    deps.resetHover()
    deps.navigate(projectHref(session.workspacePath, session.id))
    workbench.mobileSidebar.hide()
  }

  const openProject = (directory: string, follow = true, options?: { newSession?: boolean }) => {
    workbench.projects.open(directory)
    if (follow) goToProject(directory, options)
  }

  const closeProject = (directory: string) => {
    const projects = workbench.projects.list()
    const index = projects.findIndex((project) => project.worktree === directory)
    const active = deps.currentProject() === directory
    workbench.projects.close(directory)
    if (!active) return
    const successor = projects[index + 1] ?? projects[index - 1]
    if (successor) goToProject(successor.worktree)
    else deps.navigate("/")
  }

  const acceptPicked = (picked: PickedDirectories) => {
    if (!picked) return
    if (!Array.isArray(picked)) {
      openProject(picked, true, { newSession: true })
      return
    }
    picked.forEach((directory) => openProject(directory, false))
    goToProject(picked[0], { newSession: true })
  }

  async function chooseProject() {
    if (deps.hostBridge.openDirectoryPickerDialog && engineLink.isLocal()) {
      const picked = await deps.hostBridge.openDirectoryPickerDialog({
        title: deps.i18n.t("run.project.pick"),
        multiple: true,
      })
      acceptPicked(picked)
      return
    }
    deps.dialog.open(
      () => <FolderChooserDialog multiple={true} onSelect={acceptPicked} />,
      () => acceptPicked(null),
    )
  }

  return { goToProject, goToSession, openProject, closeProject, chooseProject }
}
