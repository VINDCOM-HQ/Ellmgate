import { createMemo, createSignal, createUniqueId, For, Show, type Accessor, type JSX } from "solid-js"
import {
  DragDropProvider,
  DragDropSensors,
  DragOverlay,
  SortableProvider,
  closestCenter,
  createSortable,
  type DragEvent,
} from "@thisbeyond/solid-dnd"
import { LockDragHorizontal } from "@/utils/drag-axis-lock"
import { GlyphButton } from "@ellmgate-ai/ui/controls/glyph-button"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { Tooltip } from "@ellmgate-ai/ui/overlays/tooltip"
import type { AgentSession } from "@ellmgate-ai/sdk"
import { type LocalProject } from "@/context/workbench/workbench"
import { useLocale } from "@/context/locale/locale"
import { displayName } from "./helpers"
import { ProjectChats } from "./project-chats"
import { pinnedFirst, type SidebarPins } from "./sidebar-pins"
import { useSidebarRename } from "./sidebar-rename"
import { PinnedMark, SidebarRowMenu } from "./sidebar-row-menu"
import { parentDirOf } from "@ellmgate-ai/util/file-path"
import { toBase64Url } from "@ellmgate-ai/util/base64url"

export type SidebarProjectsPanelProps = {
  projects: Accessor<LocalProject[]>
  pins: SidebarPins
  handleDragStart: (event: unknown) => void
  handleDragEnd: () => void
  handleDragOver: (event: DragEvent) => void
  onSelectProject: (worktree: string) => void
  onNewProjectChat: (worktree: string) => void
  onCloseProject: (worktree: string) => void
  onEditProject: (project: LocalProject) => void
  homedir: Accessor<string | undefined>
  currentProject: Accessor<string | undefined>
  showProjectChats: boolean
  archiveSession: (session: AgentSession) => Promise<void>
}

function ProjectListItem(props: {
  project: LocalProject
  homedir: string | undefined
  selected: boolean
  expanded?: boolean
  chatsId: string
  pinned: boolean
  pinsReady: boolean
  onPin: () => void
  onRename: () => void
  onSelect: () => void
  onNewChat: () => void
  onClose: () => void
  onEdit: () => void
}) {
  const i18n = useLocale()
  const [menuOpen, setMenuOpen] = createSignal(false)
  const sortable = createSortable(props.project.worktree)
  const name = createMemo(() => displayName(props.project))
  const shortPath = createMemo(() => {
    const dir = parentDirOf(props.project.worktree)
    const home = props.homedir
    const path = home ? dir.replace(home, "~") : dir
    return path
  })

  return (
    <div
      use:sortable
      class="group/projectrow relative"
      classList={{ "opacity-30": sortable.isActiveDraggable }}
    >
      <button
        type="button"
        aria-current={props.selected ? "true" : undefined}
        aria-expanded={props.expanded}
        aria-controls={props.expanded !== undefined ? props.chatsId : undefined}
        classList={{
          "flex w-full items-center gap-2 py-2 ps-2 pe-[4.25rem] rounded-lg text-left cursor-pointer transition-colors": true,
          "bg-selected text-link": props.selected,
          "hover:bg-hover text-foreground": !props.selected,
        }}
        onClick={props.onSelect}
        onContextMenu={(event) => {
          event.preventDefault()
          setMenuOpen(true)
        }}
      >
        <Icon
          name={props.expanded ? "chevron-down" : "chevron-right"}
          size="sm"
          class="size-3 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
        <Icon name="folder" size="sm" class="shrink-0 text-muted-foreground" aria-hidden="true" />
        <div class="min-w-0 flex-1">
          <div class="type-label truncate">{name()}</div>
          <div class="type-body-sm text-subtle-foreground truncate">{shortPath()}</div>
        </div>
        <Show when={props.pinned}><PinnedMark /></Show>
      </button>
      <div class="absolute end-2 top-1/2 flex -translate-y-1/2 items-center gap-1">
        <Tooltip content={i18n.t("nav.chats.start")} placement="right">
          <GlyphButton
            type="button"
            glyph="plus-small"
            look="quiet"
            size="sm"
            class="size-7 rounded-md"
            aria-label={i18n.t("nav.projects.newChat", { project: name() })}
            onClick={props.onNewChat}
          />
        </Tooltip>
        <SidebarRowMenu
          class="size-6 rounded-md"
          open={menuOpen()}
          onOpenChange={setMenuOpen}
          items={[
            { label: i18n.t(props.pinned ? "shared.btn.unpin" : "shared.btn.pin"), select: props.onPin, disabled: !props.pinsReady },
            { label: i18n.t("shared.btn.rename"), select: props.onRename },
            { label: i18n.t("shared.btn.edit"), select: props.onEdit },
            { label: i18n.t("projects.removeFromList"), select: props.onClose, separated: true },
          ]}
        />
      </div>
    </div>
  )
}

export function SidebarProjectsPanel(props: SidebarProjectsPanelProps): JSX.Element {
  const i18n = useLocale()
  const rename = useSidebarRename()
  const ordered = createMemo(() => pinnedFirst(props.projects(), (project) => props.pins.projectPinned(project.worktree)))
  const [collapsedProject, setCollapsedProject] = createSignal<string>()

  const projectSelected = (worktree: string) => props.currentProject() === worktree
  const chatsExpanded = (worktree: string) =>
    props.showProjectChats && projectSelected(worktree) && collapsedProject() !== worktree

  const activateProject = (worktree: string) => {
    if (props.showProjectChats && projectSelected(worktree)) {
      setCollapsedProject(chatsExpanded(worktree) ? worktree : undefined)
      return
    }
    setCollapsedProject(undefined)
    props.onSelectProject(worktree)
  }

  const startProjectChat = (worktree: string) => {
    setCollapsedProject(undefined)
    props.onNewProjectChat(worktree)
  }

  return (
    <div class="flex flex-col h-full min-h-0">
      <div class="flex-1 min-h-0 overflow-y-auto px-2 pb-2">
        <Show
          when={props.projects().length > 0}
          fallback={
            <div class="flex flex-col items-center justify-center gap-2 pt-8 px-3 text-center">
              <Icon name="folder" size="lg" class="text-subtle-foreground" />
              <p class="type-body text-subtle-foreground">{i18n.t("welcome.noProjects.title")}</p>
              <p class="type-body-sm text-subtle-foreground">{i18n.t("welcome.noProjects.body")}</p>
            </div>
          }
        >
          <DragDropProvider
            onDragStart={props.handleDragStart}
            onDragEnd={props.handleDragEnd}
            onDragOver={props.handleDragOver}
            collisionDetector={closestCenter}
          >
            <DragDropSensors />
            <LockDragHorizontal />
            <ul class="flex flex-col gap-0.5" aria-label={i18n.t("nav.tab.projects")}>
              <SortableProvider ids={ordered().map((project) => project.worktree)}>
                <For each={ordered()}>
                  {(project) => {
                    const chatsId = createUniqueId()
                    const expanded = () => chatsExpanded(project.worktree)
                    return (
                      <li class="min-w-0" data-project={toBase64Url(project.worktree)}>
                        <ProjectListItem
                          project={project}
                          homedir={props.homedir()}
                          selected={projectSelected(project.worktree)}
                          expanded={props.showProjectChats ? expanded() : undefined}
                          chatsId={chatsId}
                          pinned={props.pins.projectPinned(project.worktree)}
                          pinsReady={props.pins.ready()}
                          onPin={() => props.pins.toggleProject(project.worktree)}
                          onRename={() => rename.project(project)}
                          onSelect={() => activateProject(project.worktree)}
                          onNewChat={() => startProjectChat(project.worktree)}
                          onClose={() => props.onCloseProject(project.worktree)}
                          onEdit={() => props.onEditProject(project)}
                        />
                        <div id={chatsId} hidden={!expanded()}>
                          <Show when={expanded()}>
                            <ProjectChats project={project} pins={props.pins} archiveSession={props.archiveSession} />
                          </Show>
                        </div>
                      </li>
                    )
                  }}
                </For>
              </SortableProvider>
            </ul>
            <DragOverlay>
              {(dragged) => (
                <Show when={props.projects().find((project) => project.worktree === dragged?.id)}>
                  {(project) => (
                    <div class="bg-background rounded-lg px-3 py-2 shadow-raise">
                      <span class="type-label text-foreground">{displayName(project())}</span>
                    </div>
                  )}
                </Show>
              )}
            </DragOverlay>
          </DragDropProvider>
        </Show>
      </div>
    </div>
  )
}
