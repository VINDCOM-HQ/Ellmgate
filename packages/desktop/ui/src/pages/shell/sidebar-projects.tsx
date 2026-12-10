import { createMemo, For, Show, type Accessor, type JSX } from "solid-js"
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
import { Button } from "@ellmgate-ai/ui/controls/button"
import { GlyphButton } from "@ellmgate-ai/ui/controls/glyph-button"
import { Tooltip } from "@ellmgate-ai/ui/overlays/tooltip"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { ContextMenu } from "@ellmgate-ai/ui/overlays/context-menu"
import { type LocalProject } from "@/context/workbench/workbench"
import { useLocale } from "@/context/locale/locale"
import { displayName } from "./helpers"
import { parentDirOf } from "@ellmgate-ai/util/file-path"
import { toBase64Url } from "@ellmgate-ai/util/base64url"

export type SidebarProjectsPanelProps = {
  projects: Accessor<LocalProject[]>
  handleDragStart: (event: unknown) => void
  handleDragEnd: () => void
  handleDragOver: (event: DragEvent) => void
  onOpenProject: () => void
  openProjectLabel: JSX.Element
  onSelectProject: (worktree: string) => void
  onCloseProject: (worktree: string) => void
  onEditProject: (project: LocalProject) => void
  homedir: Accessor<string | undefined>
  currentDir: Accessor<string>
}

function ProjectListItem(props: {
  project: LocalProject
  homedir: string | undefined
  selected: boolean
  onSelect: () => void
  onClose: () => void
  onEdit: () => void
}) {
  const i18n = useLocale()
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
      data-project={toBase64Url(props.project.worktree)}
      classList={{ "opacity-30": sortable.isActiveDraggable }}
    >
      <ContextMenu>
        <ContextMenu.Trigger
          as="button"
          type="button"
          classList={{
            "w-full flex items-center gap-3 py-2 pr-10 pl-3 rounded-lg text-left cursor-default transition-colors": true,
            "bg-selected text-link": props.selected,
            "hover:bg-hover text-foreground": !props.selected,
          }}
          onClick={props.onSelect}
        >
          <Icon name="folder" size="sm" class="shrink-0 text-muted-foreground" />
          <div class="min-w-0 flex-1">
            <div class="type-label truncate">{name()}</div>
            <div class="type-body-sm text-subtle-foreground truncate">{shortPath()}</div>
          </div>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content>
            <ContextMenu.Item onSelect={props.onEdit}>
              <ContextMenu.ItemLabel>{i18n.t("shared.btn.edit")}</ContextMenu.ItemLabel>
            </ContextMenu.Item>
            <ContextMenu.Separator />
            <ContextMenu.Item onSelect={props.onClose}>
              <ContextMenu.ItemLabel>{i18n.t("projects.removeFromList")}</ContextMenu.ItemLabel>
            </ContextMenu.Item>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu>
      <div class="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 opacity-0 transition-opacity group-focus-within/projectrow:pointer-events-auto group-focus-within/projectrow:opacity-100 group-hover/projectrow:pointer-events-auto group-hover/projectrow:opacity-100">
        <Tooltip content={i18n.t("projects.removeFromList")} placement="top">
          <GlyphButton
            glyph="close"
            look="quiet"
            class="size-6 rounded-md"
            aria-label={i18n.t("projects.removeFromList")}
            data-action="remove-project"
            onClick={(event) => {
              event.preventDefault()
              event.stopPropagation()
              props.onClose()
            }}
          />
        </Tooltip>
      </div>
    </div>
  )
}

export function SidebarProjectsPanel(props: SidebarProjectsPanelProps): JSX.Element {
  const i18n = useLocale()

  return (
    <div class="flex flex-col h-full min-h-0">
      <div class="shrink-0 px-3 pt-1 pb-2">
        <Button size="md" class="w-full justify-center gap-2" onClick={props.onOpenProject}>
          <Icon name="folder-add-left" size="sm" />
          {props.openProjectLabel}
        </Button>
      </div>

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
            <div class="flex flex-col gap-0.5">
              <SortableProvider ids={props.projects().map((p) => p.worktree)}>
                <For each={props.projects()}>
                  {(project) => (
                    <ProjectListItem
                      project={project}
                      homedir={props.homedir()}
                      selected={props.currentDir() === project.worktree}
                      onSelect={() => props.onSelectProject(project.worktree)}
                      onClose={() => props.onCloseProject(project.worktree)}
                      onEdit={() => props.onEditProject(project)}
                    />
                  )}
                </For>
              </SortableProvider>
            </div>
            <DragOverlay>
              <Show when={props.projects().find((p) => p.worktree === props.currentDir())}>
                {(project) => (
                  <div class="bg-background rounded-lg px-3 py-2 shadow-raise">
                    <span class="type-label text-foreground">{displayName(project())}</span>
                  </div>
                )}
              </Show>
            </DragOverlay>
          </DragDropProvider>
        </Show>
      </div>
    </div>
  )
}
