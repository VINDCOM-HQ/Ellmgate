import { For, Show, type Component } from "solid-js"
import { FileGlyph } from "@ellmgate-ai/ui/files/file-glyph"
import { GlyphButton } from "@ellmgate-ai/ui/controls/glyph-button"
import { Tooltip } from "@ellmgate-ai/ui/overlays/tooltip"
import { parentDirOf, fileNameOf, clipFileName } from "@ellmgate-ai/util/file-path"
import type { KeyedContextItem } from "@/context/composer/draft-model"
import { lineSuffix } from "./popover-labels"

type ContextItemsProps = {
  items: KeyedContextItem[]
  active: (item: KeyedContextItem) => boolean
  openComment: (item: KeyedContextItem) => void
  remove: (item: KeyedContextItem) => void
  t: (key: string) => string
}

const FULL_PATH_DELAY_MS = 2000

const FullPath: Component<{ path: string }> = (props) => (
  <span class="flex max-w-[300px]">
    <span class="ellipsis-start min-w-0 text-inverse-foreground [unicode-bidi:plaintext]">
      {parentDirOf(props.path)}
    </span>
    <span class="shrink-0">{fileNameOf(props.path)}</span>
  </span>
)

const ContextChip: Component<{
  item: KeyedContextItem
  selected: boolean
  onOpen: () => void
  onRemove: () => void
  removeLabel: string
}> = (props) => (
  <div
    class="group flex h-12 max-w-[200px] shrink-0 flex-col rounded-md py-1 pr-1 pl-2 shadow-edge-strong transition-all hover:shadow-edge-hover"
    classList={{
      "cursor-pointer bg-selected shadow-edge-hover": props.selected,
      "bg-card": !props.selected,
      "cursor-pointer hover:bg-selected": !!props.item.commentID && !props.selected,
    }}
    onClick={() => props.onOpen()}
  >
    <div class="flex items-center gap-1.5">
      <FileGlyph path={props.item.path} class="size-3.5 shrink-0" />
      <div class="type-label-sm flex min-w-0 items-center text-xs">
        <span class="whitespace-nowrap text-foreground">{clipFileName(props.item.path, 14)}</span>
        <Show when={props.item.selection}>
          {(range) => <span class="shrink-0 whitespace-nowrap text-muted-foreground">{lineSuffix(range())}</span>}
        </Show>
      </div>
      <GlyphButton
        type="button"
        glyph="close-small"
        look="quiet"
        class="ml-auto size-3.5 text-muted-foreground transition-all hover:text-foreground"
        aria-label={props.removeLabel}
        onClick={(event: MouseEvent) => {
          event.stopPropagation()
          props.onRemove()
        }}
      />
    </div>
    <Show when={props.item.comment}>
      {(note) => <div class="type-body-sm ml-5 truncate pr-1 text-foreground">{note()}</div>}
    </Show>
  </div>
)

export const PromptContextItems: Component<ContextItemsProps> = (props) => (
  <Show when={props.items.length > 0}>
    <div class="no-scrollbar flex flex-nowrap items-start gap-2 overflow-x-auto p-2">
      <For each={props.items}>
        {(item) => (
          <Tooltip content={<FullPath path={item.path} />} placement="top" openDelay={FULL_PATH_DELAY_MS}>
            <ContextChip
              item={item}
              selected={props.active(item)}
              onOpen={() => props.openComment(item)}
              onRemove={() => props.remove(item)}
              removeLabel={props.t("compose.context.drop")}
            />
          </Tooltip>
        )}
      </For>
    </div>
  </Show>
)
