import { Show, createSignal, onCleanup, onMount } from "solid-js"
import { WebuiMessageActionTooltip } from "@/components/webui-message-action-tooltip"
import { useVoice } from "@/context/voice"
import { VOICE_FINAL_EVENT, type VoiceFinalDetail } from "@/context/voice"

export type ComposerVoiceControlsProps = {
  disabled: () => boolean
  onTranscript: (text: string) => void
  onOpenVoiceNote: () => void
  onOpenLiveVoice: () => void
}

export function ComposerVoiceControls(props: ComposerVoiceControlsProps) {
  const voice = useVoice()
  const [anyActive, setAnyActive] = createSignal(voice.stt.isListening())

  const syncActive = () => setAnyActive(voice.stt.isListening())

  onMount(() => {
    const onFinal = (e: Event) => {
      const text = (e as CustomEvent<VoiceFinalDetail>).detail?.text?.trim()
      if (!text) return
      props.onTranscript(text)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "m" && e.key !== "M") return
      if (!(e.ctrlKey || e.metaKey)) return
      if (!voice.stt.isSupported()) return
      const target = e.target as Element | null
      const inComposer = target?.closest("textarea")
      if (!inComposer && document.activeElement instanceof HTMLInputElement) return
      e.preventDefault()
      toggleDictation()
    }
    window.addEventListener(VOICE_FINAL_EVENT, onFinal)
    window.addEventListener("keydown", onKey)
    const interval = window.setInterval(syncActive, 500)
    onCleanup(() => {
      window.removeEventListener(VOICE_FINAL_EVENT, onFinal)
      window.removeEventListener("keydown", onKey)
      window.clearInterval(interval)
    })
  })

  const toggleDictation = () => {
    if (props.disabled()) return
    voice.stt.toggle()
    syncActive()
  }

  return (
    <>
      <Show when={voice.stt.isSupported()}>
        <WebuiMessageActionTooltip
          label={anyActive() ? "Stop dictation (Ctrl+M)" : "Start dictation (Ctrl+M)"}
          placement="top"
        >
          <button
            type="button"
            class={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors ${
              anyActive()
                ? "bg-red-500/15 text-red-400"
                : "text-subtle-foreground hover:bg-[var(--webui-hover-subtle)] hover:text-foreground"
            } disabled:cursor-not-allowed disabled:opacity-40`}
            disabled={props.disabled()}
            aria-label={anyActive() ? "Stop dictation" : "Start dictation"}
            aria-pressed={anyActive()}
            onClick={toggleDictation}
          >
            <MicIcon active={anyActive()} />
          </button>
        </WebuiMessageActionTooltip>
      </Show>

      <Show when={voice.recorder.isSupported()}>
        <WebuiMessageActionTooltip label="Record a voice note" placement="top">
          <button
            type="button"
            class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-subtle-foreground transition-colors hover:bg-[var(--webui-hover-subtle)] hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
            disabled={props.disabled()}
            aria-label="Record a voice note"
            onClick={() => !props.disabled() && props.onOpenVoiceNote()}
          >
            <VoiceNoteIcon />
          </button>
        </WebuiMessageActionTooltip>
      </Show>

      <Show when={voice.stt.isSupported() && voice.tts.isSupported()}>
        <WebuiMessageActionTooltip label="Start live voice chat" placement="top">
          <button
            type="button"
            class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-subtle-foreground transition-colors hover:bg-[var(--webui-hover-subtle)] hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
            disabled={props.disabled()}
            aria-label="Start live voice chat"
            onClick={() => !props.disabled() && props.onOpenLiveVoice()}
          >
            <LiveVoiceIcon />
          </button>
        </WebuiMessageActionTooltip>
      </Show>
    </>
  )
}

function MicIcon(props: { active: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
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
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M4 12v1c0 4.4 3.6 8 8 8s8-3.6 8-8v-1" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
      <rect x="9" y="3" width="6" height="13" rx="3" stroke="currentColor" stroke-width="1.5" />
      <path d="M12 21v1" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
      <circle cx="17.5" cy="6.5" r="2" fill="currentColor" opacity="0.85" />
    </svg>
  )
}

function LiveVoiceIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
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
