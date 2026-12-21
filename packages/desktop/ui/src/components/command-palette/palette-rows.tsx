import { Match, Show, Switch } from "solid-js"
import { FileGlyph } from "@ellmgate-ai/ui/files/file-glyph"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { Shortcut } from "@ellmgate-ai/ui/display/shortcut"
import { parentDirOf, fileNameOf } from "@ellmgate-ai/util/file-path"
import { useLocale } from "@/context/locale/locale"
import { formatKeybind } from "@/context/actions/actions"
import { getRelativeTime } from "@/utils/time"
import type { PaletteEntry } from "./entries"

type Of<K extends PaletteEntry["kind"]> = Extract<PaletteEntry, { kind: K }>

export function CommandRow(props: { entry: Of<"command"> }) {
  return (
    <div class="flex items-center justify-between gap-4 w-full">
      <div class="flex items-center gap-2 min-w-0 type-body">
        <span class="whitespace-nowrap text-foreground">{props.entry.title}</span>
        <Show when={props.entry.description}>
          <span class="truncate text-muted-foreground">{props.entry.description}</span>
        </Show>
      </div>
      <Show when={props.entry.keybind}>
        {(keybind) => <Shortcut class="rounded-sm">{formatKeybind(keybind())}</Shortcut>}
      </Show>
    </div>
  )
}

export function SessionRow(props: { entry: Of<"session"> }) {
  const { t } = useLocale()
  const updatedLabel = () => {
    const updated = props.entry.updated
    return updated ? getRelativeTime(new Date(updated).toISOString()) : undefined
  }
  return (
    <div class="flex items-center justify-between w-full pl-1">
      <div class="flex items-center gap-3 grow min-w-0" classList={{ "opacity-70": Boolean(props.entry.archived) }}>
        <Icon name="bubble-5" size="sm" class="shrink-0 text-subtle-foreground" />
        <div class="min-w-0">
          <div class="flex min-w-0 items-center gap-2 type-body">
            <span class="truncate text-foreground">{props.entry.title}</span>
            <Show when={props.entry.archived}>
              <span class="shrink-0 type-label-sm text-muted-foreground">{t("projects.chats.archived")}</span>
            </Show>
            <span class="truncate text-muted-foreground">{props.entry.description}</span>
          </div>
          <Show when={props.entry.textMatch}>
            {(match) => <span class="block truncate type-body-sm text-muted-foreground">{match().excerpt}</span>}
          </Show>
        </div>
      </div>
      <Show when={updatedLabel()}>
        {(label) => <span class="ml-2 whitespace-nowrap type-body-sm text-muted-foreground">{label()}</span>}
      </Show>
    </div>
  )
}

export function FileRow(props: { path: string }) {
  return (
    <div class="flex items-center gap-3 w-full min-w-0 pl-1">
      <FileGlyph path={props.path} class="size-4 shrink-0" />
      <div class="flex items-center min-w-0 type-body">
        <span class="min-w-0 truncate text-muted-foreground">{parentDirOf(props.path)}</span>
        <span class="whitespace-nowrap text-foreground">{fileNameOf(props.path)}</span>
      </div>
    </div>
  )
}

const asCommand = (entry: PaletteEntry) => (entry.kind === "command" ? entry : undefined)
const asSession = (entry: PaletteEntry) => (entry.kind === "session" ? entry : undefined)
const asFile = (entry: PaletteEntry) => (entry.kind === "file" ? entry : undefined)

export function PaletteRow(props: { entry: PaletteEntry }) {
  return (
    <Switch>
      <Match when={asCommand(props.entry)}>{(entry) => <CommandRow entry={entry()} />}</Match>
      <Match when={asSession(props.entry)}>{(entry) => <SessionRow entry={entry()} />}</Match>
      <Match when={asFile(props.entry)}>{(entry) => <FileRow path={entry().path} />}</Match>
    </Switch>
  )
}
