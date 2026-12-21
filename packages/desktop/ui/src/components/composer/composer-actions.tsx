import { Match, Show, Switch, type Component } from "solid-js"
import type { AgentProfile } from "@ellmgate-ai/sdk"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { GlyphButton } from "@ellmgate-ai/ui/controls/glyph-button"
import { Tooltip } from "@ellmgate-ai/ui/overlays/tooltip"
import { ContextMeter } from "@/components/chat-view/context-meter"
import { VoiceControls } from "@/components/voice-controls"
import { useLocale } from "@/context/locale/locale"

import { SEND_BLOCKED_STATUS_ID } from "./send-blocked-status"
import { improveShown, primaryAction } from "./composer-rules"

type ComposerActionsProps = {
  mode: "normal" | "shell"
  working: boolean
  improveAgent: Pick<AgentProfile, "improvementOffered"> | undefined
  topLevel: boolean
  loopRunning: boolean
  dirty: boolean
  commentCount: number
  sendBlocked: boolean
  voiceAvailable: boolean
  acceptedFiles: readonly string[]
  onAttach: (file: File) => void
  onOpenVoiceNote: () => void
  onOpenLiveVoice: () => void
  onStop: () => void
  onImprove: (event: MouseEvent) => void
}

const AttachButton: Component<{ onAttach: (file: File) => void; accept: readonly string[] }> = (props) => {
  const i18n = useLocale()
  const picker = { input: undefined as HTMLInputElement | undefined }
  const label = () => i18n.t("compose.attach")
  return (
    <>
      <input
        ref={(el) => (picker.input = el)}
        type="file"
        accept={props.accept.join(",")}
        class="hidden"
        onChange={(event) => {
          const chosen = event.currentTarget.files?.[0]
          if (chosen) props.onAttach(chosen)
          event.currentTarget.value = ""
        }}
      />
      <Tooltip placement="top" content={label()}>
        <Button
          type="button"
          look="quiet"
          class="size-6 px-1"
          aria-label={label()}
          onClick={() => picker.input?.click()}
        >
          <Icon name="photo" class="size-4.5" />
        </Button>
      </Tooltip>
    </>
  )
}

const SendHint: Component<{ working: boolean }> = (props) => {
  const i18n = useLocale()
  return (
    <Switch>
      <Match when={props.working}>
        <div class="flex items-center gap-2">
          <span>{i18n.t("compose.stop")}</span>
          <span class="type-label-sm text-[10px] text-muted-foreground">{i18n.t("shared.keycap.esc")}</span>
        </div>
      </Match>
      <Match when={!props.working}>
        <div class="flex items-center gap-2">
          <span>{i18n.t("compose.send")}</span>
          <Icon name="enter" size="sm" class="text-muted-foreground" />
        </div>
      </Match>
    </Switch>
  )
}

const ImproveButton: Component<{ disabled: boolean; onImprove: (event: MouseEvent) => void }> = (props) => {
  const i18n = useLocale()
  return (
    <Tooltip placement="top" content={i18n.t("chat.improve.actionHint")}>
      <Button
        type="button"
        look="quiet"
        size="sm"
        data-action="prompt-improve"
        disabled={props.disabled}
        onClick={(event: MouseEvent) => props.onImprove(event)}
      >
        <Icon name="refresh" size="sm" />
        {i18n.t("chat.improve.action")}
      </Button>
    </Tooltip>
  )
}

export const ComposerActions: Component<ComposerActionsProps> = (props) => {
  const i18n = useLocale()
  const nothingToSend = () => !props.dirty && !props.working && props.commentCount === 0
  const actionLabel = () => i18n.t(props.working ? "compose.stop" : "compose.send")

  return (
    <div class="flex shrink-0 items-center gap-1">
      <div class="mr-1 flex items-center gap-1">
        <ContextMeter />
        <Show when={props.mode === "normal"}>
          <Show when={props.acceptedFiles.length > 0}>
            <AttachButton onAttach={props.onAttach} accept={props.acceptedFiles} />
          </Show>
          <Show when={props.voiceAvailable}>
            <VoiceControls
              disabled={() => props.working}
              onOpenVoiceNote={props.onOpenVoiceNote}
              onOpenLiveVoice={props.onOpenLiveVoice}
            />
          </Show>
        </Show>
      </div>
      <Show
        when={improveShown({
          mode: props.mode,
          working: props.working,
          agent: props.improveAgent,
          topLevel: props.topLevel,
          loopRunning: props.loopRunning,
        })}
      >
        <ImproveButton disabled={props.sendBlocked || !props.dirty} onImprove={props.onImprove} />
      </Show>
      <Tooltip placement="top" suppress={!props.dirty && !props.working} content={<SendHint working={props.working} />}>
        <GlyphButton
          type={primaryAction({ working: props.working }).type}
          data-action={`prompt-${primaryAction({ working: props.working }).kind}`}
          onClick={(event: MouseEvent) => {
            if (primaryAction({ working: props.working }).kind !== "stop") return
            event.preventDefault()
            props.onStop()
          }}
          look="filled"
          class="size-6"
          glyph={props.working ? "stop" : "arrow-up"}
          disabled={props.sendBlocked || nothingToSend()}
          aria-label={actionLabel()}
          aria-describedby={props.sendBlocked ? SEND_BLOCKED_STATUS_ID : undefined}
        />
      </Tooltip>
    </div>
  )
}
