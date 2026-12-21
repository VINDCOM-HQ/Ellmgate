import { Show, type JSX } from "solid-js"
import { GlyphButton } from "@ellmgate-ai/ui/controls/glyph-button"
import { DropdownMenu } from "@ellmgate-ai/ui/overlays/dropdown-menu"
import { InlineField } from "@ellmgate-ai/ui/controls/inline-field"
import { Tooltip } from "@ellmgate-ai/ui/overlays/tooltip"
import type { TitleEditorState } from "./use-title-editor"

type Translate = (key: string, vars?: Record<string, string | number | boolean>) => string

export type SessionTitleBarProps = {
  sessionId: string
  title?: string
  parentId?: string
  centered: boolean
  editor: TitleEditorState
  t: Translate
  fieldRef: (el: HTMLInputElement) => void
  onBeginEdit: () => void
  onCancelEdit: () => void
  onCommitEdit: () => void | Promise<void>
  onDraft: (value: string) => void
  onMenuChange: (open: boolean) => void
  onRenameQueued: (queued: boolean) => void
  onBack: () => void
  onArchive: (sessionId: string) => void
  onDelete: (sessionId: string) => void
  extra?: JSX.Element
}

export function SessionTitleBar(props: SessionTitleBarProps) {
  const handleFieldKey = (event: KeyboardEvent) => {
    event.stopPropagation()
    if (event.key !== "Enter" && event.key !== "Escape") return
    event.preventDefault()
    if (event.key === "Enter") void props.onCommitEdit()
    else props.onCancelEdit()
  }

  const finishMenuClose = (event: Event) => {
    if (!props.editor.pendingRename) return
    event.preventDefault()
    props.onRenameQueued(false)
    props.onBeginEdit()
  }

  const queueRename = () => {
    props.onRenameQueued(true)
    props.onMenuChange(false)
  }

  const heading = () => (
    <h1 class="type-title text-foreground truncate min-w-0" onDblClick={props.onBeginEdit}>
      {props.title}
    </h1>
  )

  return (
    <header
      class="sticky top-0 z-30 w-full bg-background px-4 md:px-6"
      classList={{ "md:max-w-200 md:mx-auto 3xl:max-w-[1200px]": props.centered }}
    >
      <nav class="h-10 flex items-center gap-2">
        <div class="flex flex-1 min-w-0 items-center gap-1">
          <Show when={props.parentId}>
            <GlyphButton
              glyph="arrow-left"
              look="quiet"
              tabIndex={-1}
              aria-label={props.t("shared.btn.back")}
              onClick={props.onBack}
            />
          </Show>
          <Show when={props.editor.editing} fallback={<Show when={props.title}>{heading()}</Show>}>
            <InlineField
              ref={props.fieldRef}
              class="type-title text-foreground grow-1 min-w-0"
              value={props.editor.draft}
              disabled={props.editor.saving}
              onInput={(event) => props.onDraft(event.currentTarget.value)}
              onKeyDown={handleFieldKey}
              onBlur={props.onCancelEdit}
            />
          </Show>
        </div>
        {props.extra}
        <Show when={props.sessionId}>
          {(id) => (
            <div class="shrink-0 flex">
              <DropdownMenu open={props.editor.menuOpen} onOpenChange={props.onMenuChange}>
                <Tooltip content={props.t("shared.btn.more")} placement="top">
                  <DropdownMenu.Trigger
                    as={GlyphButton}
                    glyph="dot-grid"
                    look="quiet"
                    class="size-6 rounded-md data-[expanded]:bg-pressed"
                    aria-label={props.t("shared.btn.more")}
                  />
                </Tooltip>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content onCloseAutoFocus={finishMenuClose}>
                    <DropdownMenu.Item onSelect={queueRename}>
                      <DropdownMenu.ItemLabel>{props.t("shared.btn.rename")}</DropdownMenu.ItemLabel>
                    </DropdownMenu.Item>
                    <DropdownMenu.Item onSelect={() => props.onArchive(id())}>
                      <DropdownMenu.ItemLabel>{props.t("shared.btn.archive")}</DropdownMenu.ItemLabel>
                    </DropdownMenu.Item>
                    <DropdownMenu.Separator />
                    <DropdownMenu.Item onSelect={() => props.onDelete(id())}>
                      <DropdownMenu.ItemLabel>{props.t("shared.btn.delete")}</DropdownMenu.ItemLabel>
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu>
            </div>
          )}
        </Show>
      </nav>
    </header>
  )
}
