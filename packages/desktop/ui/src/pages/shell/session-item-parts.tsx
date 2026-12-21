import { Match, Show, Switch } from "solid-js"
import type { PromptMessage } from "@ellmgate-ai/sdk"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { SidebarRowMenu } from "./sidebar-row-menu"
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

function IdleGlyph(props: { agentTinted?: boolean }) {
  return (
    <Show when={props.agentTinted} fallback={<Icon name="dash" size="sm" class="text-subtle-foreground" />}>
      <span data-slot="agent-idle-ring" class="size-2 rounded-full border-[1.5px] border-current" />
    </Show>
  )
}

export function StatusGlyph(props: { state: SessionIndicator; agentTinted?: boolean }) {
  const tone = () => DOT_TONE[props.state]
  return (
    <Switch fallback={<IdleGlyph agentTinted={props.agentTinted} />}>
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
  busy?: boolean
  pinned: boolean
  pinsReady: boolean
  onPin: () => void
  onRename: () => void
  onArchive: () => void
  onDelete: () => void
}) {
  const { t } = useLocale()
  const corner = () => (props.dense ? "top-0.5 end-0.5" : "top-1 end-1")
  return (
    <SidebarRowMenu
      class={`absolute ${corner()} size-6 rounded-md`}
      items={[
        { label: t(props.pinned ? "shared.btn.unpin" : "shared.btn.pin"), select: props.onPin, disabled: !props.pinsReady },
        { label: t("shared.btn.rename"), select: props.onRename },
        { label: t("shared.btn.archive"), select: props.onArchive, separated: true },
        { label: t("shared.btn.delete"), select: props.onDelete, disabled: props.busy },
      ]}
    />
  )
}
