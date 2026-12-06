import { For, Match, Show, Switch, type Component, type JSX } from "solid-js"
import { FileGlyph } from "@ellmgate-ai/ui/files/file-glyph"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { slashBadgeKey, splitMentionPath } from "./popover-labels"

export type AtOption =
  | { type: "agent"; name: string; display: string }
  | { type: "file"; path: string; display: string; recent?: boolean }

export interface SlashCommand {
  id: string
  trigger: string
  title: string
  description?: string
  usage?: string
  keybind?: string
  type: "builtin" | "custom"
  source?: "command" | "mcp" | "skill" | "plugin"
}

type PromptPopoverProps = {
  popover: "at" | "slash" | null
  setSlashPopoverRef: (el: HTMLDivElement) => void
  atFlat: AtOption[]
  atActive?: string
  atKey: (item: AtOption) => string
  setAtActive: (id: string) => void
  onAtSelect: (item: AtOption) => void
  slashFlat: SlashCommand[]
  slashActive?: string
  setSlashActive: (id: string) => void
  onSlashSelect: (item: SlashCommand) => void
  commandKeybind: (id: string) => string | undefined
  t: (key: string) => string
}

const MENTION_LIMIT = 10

const EmptyNote: Component<{ text: string }> = (props) => (
  <div class="type-body text-muted-foreground px-2 py-1">{props.text}</div>
)

const OptionRow: Component<{
  active: boolean
  dense?: boolean
  slashId?: string
  onPick: () => void
  onHover: () => void
  children: JSX.Element
}> = (props) => (
  <button
    type="button"
    data-slash-id={props.slashId}
    class="flex w-full items-center rounded-md px-2 text-left"
    classList={{
      "gap-x-2 py-0.5": props.dense,
      "justify-between gap-4 py-1": !props.dense,
      "bg-raised-hover": props.active,
    }}
    onClick={() => props.onPick()}
    onMouseEnter={() => props.onHover()}
  >
    {props.children}
  </button>
)

const AgentMention: Component<{ name: string }> = (props) => (
  <>
    <Icon name="brain" size="sm" class="shrink-0 text-info" />
    <span class="type-body whitespace-nowrap text-foreground">@{props.name}</span>
  </>
)

const FileMention: Component<{ path: string }> = (props) => {
  const parts = () => splitMentionPath(props.path)
  return (
    <>
      <FileGlyph path={props.path} class="size-4 shrink-0" />
      <div class="type-body flex min-w-0 items-center">
        <span class="min-w-0 truncate whitespace-nowrap text-muted-foreground">{parts().folder}</span>
        <Show when={parts().leaf}>{(leaf) => <span class="whitespace-nowrap text-foreground">{leaf()}</span>}</Show>
      </div>
    </>
  )
}

const MentionList: Component<PromptPopoverProps> = (props) => (
  <Show when={props.atFlat.length > 0} fallback={<EmptyNote text={props.t("compose.menu.noMatch")} />}>
    <For each={props.atFlat.slice(0, MENTION_LIMIT)}>
      {(item) => (
        <OptionRow
          dense
          active={props.atActive === props.atKey(item)}
          onPick={() => props.onAtSelect(item)}
          onHover={() => props.setAtActive(props.atKey(item))}
        >
          {item.type === "agent" ? <AgentMention name={item.name} /> : <FileMention path={item.path} />}
        </OptionRow>
      )}
    </For>
  </Show>
)

const CommandList: Component<PromptPopoverProps> = (props) => (
  <Show when={props.slashFlat.length > 0} fallback={<EmptyNote text={props.t("compose.menu.noCommand")} />}>
    <For each={props.slashFlat}>
      {(command) => {
        const badge = () => slashBadgeKey(command)
        const keybind = () => props.commandKeybind(command.id)
        return (
          <OptionRow
            slashId={command.id}
            active={props.slashActive === command.id}
            onPick={() => props.onSlashSelect(command)}
            onHover={() => props.setSlashActive(command.id)}
          >
            <div class="flex min-w-0 items-center gap-2">
              <span class="type-body whitespace-nowrap text-foreground">/{command.trigger}</span>
              <Show when={command.usage}>
                {(usage) => <span class="type-body whitespace-nowrap font-mono text-muted-foreground">{usage()}</span>}
              </Show>
              <Show when={command.description}>
                {(description) => <span class="type-body truncate text-muted-foreground">{description()}</span>}
              </Show>
            </div>
            <div class="flex shrink-0 items-center gap-2">
              <Show when={badge()}>
                {(key) => (
                  <span class="type-label-sm rounded bg-inset px-1.5 py-0.5 text-xs text-subtle-foreground">
                    {props.t(key())}
                  </span>
                )}
              </Show>
              <Show when={keybind()}>
                {(combo) => <span class="type-body-sm text-subtle-foreground">{combo()}</span>}
              </Show>
            </div>
          </OptionRow>
        )
      }}
    </For>
  </Show>
)

export const PromptPopover: Component<PromptPopoverProps> = (props) => (
  <Show when={props.popover}>
    <div
      ref={(el) => {
        if (props.popover === "slash") props.setSlashPopoverRef(el)
      }}
      class="no-scrollbar absolute inset-x-0 -top-3 flex max-h-80 min-h-10 origin-bottom-left -translate-y-full flex-col overflow-auto rounded-md border border-border-strong bg-popover p-2 shadow-raise"
      onMouseDown={(event) => event.preventDefault()}
    >
      <Switch>
        <Match when={props.popover === "at"}>
          <MentionList {...props} />
        </Match>
        <Match when={props.popover === "slash"}>
          <CommandList {...props} />
        </Match>
      </Switch>
    </div>
  </Show>
)
