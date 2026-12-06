import { Show } from "solid-js"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { Tooltip } from "@ellmgate-ai/ui/overlays/tooltip"
import { useVoice } from "@/context/voice"

export type VoiceControlsProps = {
  disabled?: () => boolean
  onOpenVoiceNote: () => void
  onOpenLiveVoice: () => void
}

export function VoiceControls(props: VoiceControlsProps) {
  const voice = useVoice()
  const active = () => voice.stt.isListening()
  const isDisabled = () => props.disabled?.() ?? false

  const toggleDictation = () => {
    if (isDisabled()) return
    voice.stt.toggle()
  }

  return (
    <>
      <Show when={voice.stt.isSupported()}>
        <Tooltip
          placement="top"
          content={
            <div class="flex items-center gap-2">
              <span>{active() ? "Stop dictation" : "Start dictation"}</span>
              <span class="text-[10px] font-mono opacity-60">Ctrl+M</span>
            </div>
          }
        >
          <Button
            type="button"
            look="quiet"
            class={`size-6 px-1 ${active() ? "text-destructive animate-pulse" : ""}`}
            disabled={isDisabled()}
            onClick={toggleDictation}
            aria-label={active() ? "Stop dictation" : "Start dictation"}
            aria-pressed={active()}
          >
            <MicIcon active={active()} />
          </Button>
        </Tooltip>
      </Show>

      <Show when={voice.recorder.isSupported()}>
        <Tooltip placement="top" content="Record a voice note">
          <Button
            type="button"
            look="quiet"
            class="size-6 px-1"
            disabled={isDisabled()}
            onClick={() => !isDisabled() && props.onOpenVoiceNote()}
            aria-label="Record a voice note"
          >
            <VoiceNoteIcon />
          </Button>
        </Tooltip>
      </Show>

      <Show when={voice.stt.isSupported() && voice.tts.isSupported()}>
        <Tooltip placement="top" content="Start live voice chat">
          <Button
            type="button"
            look="quiet"
            class="size-6 px-1"
            disabled={isDisabled()}
            onClick={() => !isDisabled() && props.onOpenLiveVoice()}
            aria-label="Start live voice chat"
          >
            <LiveVoiceIcon />
          </Button>
        </Tooltip>
      </Show>
    </>
  )
}

function MicIcon(props: { active: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" class="size-4" aria-hidden="true">
      <rect
        x="9"
        y="3"
        width="6"
        height="12"
        rx="3"
        stroke="currentColor"
        stroke-width="1.5"
        fill={props.active ? "currentColor" : "none"}
        fill-opacity={props.active ? "0.25" : "0"}
      />
      <path d="M6 11a6 6 0 0 0 12 0" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
      <path d="M12 17v4M9 21h6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
    </svg>
  )
}

function VoiceNoteIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" class="size-4" aria-hidden="true">
      <path d="M4 12v1c0 4.4 3.6 8 8 8s8-3.6 8-8v-1" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
      <rect x="9" y="3" width="6" height="13" rx="3" stroke="currentColor" stroke-width="1.5" />
      <path d="M12 21v1" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
      <circle cx="17.5" cy="6.5" r="2" fill="currentColor" opacity="0.85" />
    </svg>
  )
}

function LiveVoiceIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" class="size-4" aria-hidden="true">
      <circle cx="12" cy="12" r="4" stroke="currentColor" stroke-width="1.5" />
      <path
        d="M6 12a6 6 0 0 1 12 0M3 12a9 9 0 0 1 18 0"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linecap="round"
      />
    </svg>
  )
}
