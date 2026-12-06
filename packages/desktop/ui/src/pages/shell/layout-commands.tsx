import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import type { useTheme, ColorScheme, Palette } from "@ellmgate-ai/ui/theme"
import type { useModalStack } from "@ellmgate-ai/ui/providers/modal-stack"
import type { CommandOption } from "@/context/actions/actions"
import type { LocalProject, useWorkbench } from "@/context/workbench/workbench"
import type { useLocale } from "@/context/locale/locale"
import type { Settings } from "@/context/workspace/store/types"
import { DialogMemory } from "@/components/dialog-memory"
import { DialogSharedSessions, sessionExportsEnabled } from "@/components/session-export"
import type { createAppearanceControls } from "./appearance-controls"
import { DEFAULT_KEYBINDS } from "@/context/actions/default-keybinds"
import { LOCALE_COMMAND_PREFIX, SCHEME_COMMAND_PREFIX, THEME_COMMAND_PREFIX } from "@/context/actions/action-ids"

type Translate = ReturnType<typeof useLocale>["t"]

export type LayoutCommandDeps = {
  i18n: ReturnType<typeof useLocale>
  workbench: ReturnType<typeof useWorkbench>
  theme: ReturnType<typeof useTheme>
  dialog: ReturnType<typeof useModalStack>
  appearance: ReturnType<typeof createAppearanceControls>
  route: { dir?: string; id?: string }
  currentDir: string
  currentProject?: LocalProject
  workspacesEnabled: boolean
  exportConfig: Settings | undefined
  chooseProject: () => void
  openSettings: () => void
  stepSession: (offset: number) => void
  stepUnseenSession: (offset: number) => void
  archiveCurrent: () => void
  createWorkspace: (project: LocalProject) => void | Promise<void>
}

function toggleWorkspaces(deps: LayoutCommandDeps) {
  const project = deps.currentProject
  if (!project || project.vcs !== "git") return
  const wasEnabled = deps.workbench.sidebar.workspaces(project.worktree)()
  deps.workbench.sidebar.toggleWorkspaces(project.worktree)
  const t = deps.i18n.t
  showToast(
    wasEnabled
      ? { title: t("worktrees.toast.off"), description: t("worktrees.toast.offBody") }
      : { title: t("worktrees.toast.on"), description: t("worktrees.toast.onBody") },
  )
}

function sessionCommands(deps: LayoutCommandDeps, t: Translate): CommandOption[] {
  const category = t("run.group.chat")
  const steps = [
    {
      id: "chat:prev",
      title: t("run.chat.prev"),
      keybind: DEFAULT_KEYBINDS["chat:prev"],
      run: () => deps.stepSession(-1),
    },
    {
      id: "chat:next",
      title: t("run.chat.next"),
      keybind: DEFAULT_KEYBINDS["chat:next"],
      run: () => deps.stepSession(1),
    },
    {
      id: "chat:prev-unread",
      title: t("run.chat.prevUnread"),
      keybind: DEFAULT_KEYBINDS["chat:prev-unread"],
      run: () => deps.stepUnseenSession(-1),
    },
    {
      id: "chat:next-unread",
      title: t("run.chat.nextUnread"),
      keybind: DEFAULT_KEYBINDS["chat:next-unread"],
      run: () => deps.stepUnseenSession(1),
    },
  ]
  return [
    ...steps.map((entry) => ({
      id: entry.id,
      title: entry.title,
      category,
      keybind: entry.keybind,
      onSelect: entry.run,
    })),
    {
      id: "chat:shelve",
      title: t("run.chat.archive"),
      category,
      keybind: DEFAULT_KEYBINDS["chat:shelve"],
      disabled: !deps.route.dir || !deps.route.id,
      onSelect: deps.archiveCurrent,
    },
  ]
}

function workspaceCommands(deps: LayoutCommandDeps, t: Translate): CommandOption[] {
  const category = t("run.group.worktree")
  return [
    {
      id: "worktree:create",
      title: t("worktrees.create"),
      category,
      keybind: DEFAULT_KEYBINDS["worktree:create"],
      disabled: !deps.workspacesEnabled,
      onSelect: () => (deps.currentProject ? deps.createWorkspace(deps.currentProject) : undefined),
    },
    {
      id: "worktree:mode",
      title: t("run.worktrees.switch"),
      description: t("run.worktrees.switch.hint"),
      category,
      slash: "workspace",
      disabled: deps.currentProject?.vcs !== "git",
      onSelect: () => toggleWorkspaces(deps),
    },
  ]
}

function sharedSessionCommands(deps: LayoutCommandDeps, t: Translate): CommandOption[] {
  if (!sessionExportsEnabled(deps.exportConfig)) return []
  return [
    {
      id: "share:browse",
      title: t("run.share.list"),
      description: t("run.share.list.hint"),
      category: t("run.group.chat"),
      slash: "shared",
      onSelect: () => deps.dialog.open(() => <DialogSharedSessions directory={deps.currentDir} />),
    },
  ]
}

function previewCommand(
  theme: LayoutCommandDeps["theme"],
  base: Pick<CommandOption, "id" | "title" | "category">,
  preview: () => void,
): CommandOption {
  return {
    ...base,
    onSelect: () => theme.commitPreview(),
    onHighlight: () => {
      preview()
      return () => theme.cancelPreview()
    },
  }
}

function appearanceCommands(deps: LayoutCommandDeps, t: Translate): CommandOption[] {
  const { theme, appearance, i18n } = deps
  const themeCategory = t("run.group.look")
  const languageCategory = t("run.group.lang")
  const palettes = theme.palettes.map((palette: Palette) =>
    previewCommand(
      theme,
      {
        id: `${THEME_COMMAND_PREFIX}${palette}`,
        title: t("run.look.useAccent", { theme: appearance.paletteLabel(palette) }),
        category: themeCategory,
      },
      () => theme.previewPalette(palette),
    ),
  )
  const schemes = appearance.schemeOrder.map((scheme: ColorScheme) =>
    previewCommand(
      theme,
      {
        id: `${SCHEME_COMMAND_PREFIX}${scheme}`,
        title: t("run.look.useScheme", { scheme: appearance.schemeLabel(scheme) }),
        category: themeCategory,
      },
      () => theme.previewColorScheme(scheme),
    ),
  )
  const locales = i18n.locales.map((locale) => ({
    id: `${LOCALE_COMMAND_PREFIX}${locale}`,
    title: t("run.lang.use", { language: i18n.label(locale) }),
    category: languageCategory,
    onSelect: () => appearance.setLocale(locale),
  }))
  return [
    ...palettes,
    {
      id: "look:next-mode",
      title: t("run.look.nextScheme"),
      category: themeCategory,
      keybind: DEFAULT_KEYBINDS["look:next-mode"],
      onSelect: () => appearance.cycleColorScheme(1),
    },
    ...schemes,
    {
      id: "locale:next",
      title: t("run.lang.next"),
      category: languageCategory,
      onSelect: () => appearance.cycleLanguage(1),
    },
    ...locales,
  ]
}

export function buildLayoutCommands(deps: LayoutCommandDeps): CommandOption[] {
  const t = deps.i18n.t
  const system = t("run.group.system")
  return [
    {
      id: "layout:sidebar",
      title: t("run.nav.toggle"),
      category: t("run.group.view"),
      keybind: DEFAULT_KEYBINDS["layout:sidebar"],
      onSelect: () => deps.workbench.sidebar.toggle(),
    },
    {
      id: "project:browse",
      title: t("run.project.pick"),
      category: t("run.group.project"),
      keybind: DEFAULT_KEYBINDS["project:browse"],
      onSelect: deps.chooseProject,
    },
    {
      id: "prefs:show",
      title: t("run.prefs.open"),
      category: t("run.group.prefs"),
      keybind: DEFAULT_KEYBINDS["prefs:show"],
      onSelect: deps.openSettings,
    },
    {
      id: "memory:show",
      title: t("run.memory.show"),
      category: system,
      keybind: DEFAULT_KEYBINDS["memory:show"],
      slash: "memory",
      onSelect: () => deps.dialog.open(() => <DialogMemory />),
    },
    ...sessionCommands(deps, t),
    ...workspaceCommands(deps, t),
    {
      id: "look:next-theme",
      title: t("run.look.nextAccent"),
      category: t("run.group.look"),
      keybind: DEFAULT_KEYBINDS["look:next-theme"],
      onSelect: () => deps.appearance.cycleTheme(1),
    },
    ...sharedSessionCommands(deps, t),
    ...appearanceCommands(deps, t),
  ]
}
