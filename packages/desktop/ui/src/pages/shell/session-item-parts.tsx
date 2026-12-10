import { Match, Show, Switch } from "solid-js"
import type { PromptMessage } from "@ellmgate-ai/sdk"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { GlyphButton } from "@ellmgate-ai/ui/controls/glyph-button"
import { TurnRail } from "@ellmgate-ai/ui/chat/turn-rail"
import { Spinner } from "@ellmgate-ai/ui/feedback/spinner"
import { Tooltip } from "@ellmgate-ai/ui/overlays/tooltip"
import { useLocale } from "@/context/locale/locale"
import type { SessionIndicator } from "./session-status"

const DOT_TONE: Partial<Record<SessionIndicator, string>> = {
  permission: "bg-warning",
  error: "bg-diff-delete",
  unseen: "bg-link",
}

export function StatusGlyph(props: { state: SessionIndicator }) {
  const tone = () => DOT_TONE[props.state]
  return (
    <Switch fallback={<Icon name="dash" size="sm" class="text-subtle-foreground" />}>
      <Match when={props.state === "working"}>
        <Spinner class="size-[15px]" />
      </Match>
      <Match when={props.state === "recoverable"}>
        <Tooltip content="Interrupted — click to resume" placement="right" gutter={6}>
          <span class="size-1.5 rounded-full bg-warning animate-pulse" />
        </Tooltip>
      </Match>
      <Match when={tone()}>{(cls) => <span class={`size-1.5 rounded-full ${cls()}`} />}</Match>
    </Switch>
  )
}

export function SessionPreview(props: {
  loaded: boolean
  prompts: PromptMessage[]
  label: (message: PromptMessage) => string | undefined
  onPick: (message: PromptMessage) => void
}) {
  const { t } = useLocale()
  return (
    <Show when={props.loaded} fallback={<div class="type-body-sm text-muted-foreground">{t("timeline.fetching")}</div>}>
      <div class="h-full max-h-72 overflow-y-auto">
        <TurnRail
          messages={props.prompts}
          current={undefined}
          labelFor={props.label}
          onPick={props.onPick}
          density="full"
          class="w-60"
        />
      </div>
    </Show>
  )
}

export function SessionRowActions(props: {
  dense?: boolean
  mobile?: boolean
  busy?: boolean
  onArchive: () => void
  onDelete: () => void
}) {
  const { t } = useLocale()
  const corner = () => (props.dense ? "top-0.5 right-0.5" : "top-1 right-1")
  const visibility = () => (props.mobile ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0")
  return (
    <div
      class={`absolute ${corner()} flex items-center gap-0.5 transition-opacity group-focus-within/session:pointer-events-auto group-focus-within/session:opacity-100 group-hover/session:pointer-events-auto group-hover/session:opacity-100 ${visibility()}`}
    >
      <Tooltip content={t("shared.btn.archive")} placement="top">
        <GlyphButton
          glyph="archive"
          look="quiet"
          class="size-6 rounded-md"
          aria-label={t("shared.btn.archive")}
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            props.onArchive()
          }}
        />
      </Tooltip>
      <Tooltip content={t("shared.btn.delete")} placement="top">
        <GlyphButton
          glyph="trash"
          look="quiet"
          class="size-6 rounded-md"
          aria-label={t("shared.btn.delete")}
          data-action="delete-session"
          disabled={props.busy}
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            props.onDelete()
          }}
        />
      </Tooltip>
    </div>
  )
}
