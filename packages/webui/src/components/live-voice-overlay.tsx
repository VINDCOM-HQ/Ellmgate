import { Show, createEffect, createSignal, on, onCleanup, onMount, untrack } from "solid-js"
import { CONTINUOUS_LISTENING } from "@ellmgate-ai/ui/hooks/speech-recognition"
import { useVoice } from "@/context/voice"

export type LiveVoiceStatus = "idle" | "listening" | "thinking" | "speaking"

export type LiveVoiceOverlayProps = {
  open: () => boolean
  onClose: () => void
  onSpeakPrompt: (prompt: string) => Promise<string>
  externalStatus?: () => "idle" | "thinking"
}

const AUTO_SUBMIT_PAUSE_MS = 1200
const MIN_UTTERANCE_CHARS = 2

export function LiveVoiceOverlay(props: LiveVoiceOverlayProps) {
  const voice = useVoice()
  const [status, setStatus] = createSignal<LiveVoiceStatus>("idle")
  const [pending, setPending] = createSignal("")
  const [lastReply, setLastReply] = createSignal("")
  const [error, setError] = createSignal<string | null>(null)
  let silenceTimer: number | undefined

  const resetSilence = () => {
    if (silenceTimer !== undefined) window.clearTimeout(silenceTimer)
    silenceTimer = undefined
  }

  const armSilence = () => {
    resetSilence()
    silenceTimer = window.setTimeout(() => {
      const text = pending().trim()
      if (text.length < MIN_UTTERANCE_CHARS) return
      void submit(text)
    }, AUTO_SUBMIT_PAUSE_MS)
  }

  const submit = async (text: string) => {
    resetSilence()
    setPending("")
    voice.stt.stop()
    setStatus("thinking")
    setLastReply("")
    try {
      const reply = await props.onSpeakPrompt(text)
      if (!props.open()) return
      setLastReply(reply)
      if (reply && voice.tts.isSupported()) {
        setStatus("speaking")
        voice.tts.speak(reply)
      } else {
        resumeListening()
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong")
      resumeListening()
    }
  }

  const resumeListening = () => {
    setStatus("listening")
    voice.stt.start(CONTINUOUS_LISTENING)
    if (!untrack(voice.stt.isListening)) setStatus("idle")
  }

  onMount(() => {
    const onFinal = (e: Event) => {
      if (!props.open()) return
      const chunk = (e as CustomEvent<{ text: string }>).detail?.text?.trim()
      if (!chunk) return
      setPending((p) => (p ? `${p} ${chunk}` : chunk))
      armSilence()
    }
    const onInterim = () => {
      if (!props.open()) return
      armSilence()
    }
    window.addEventListener("ellmgate:voice-final", onFinal)
    window.addEventListener("ellmgate:voice-interim", onInterim)
    onCleanup(() => {
      window.removeEventListener("ellmgate:voice-final", onFinal)
      window.removeEventListener("ellmgate:voice-interim", onInterim)
    })
  })

  createEffect(() => {
    if (props.open()) {
      setError(null)
      setPending("")
      setLastReply("")
      resumeListening()
    } else {
      resetSilence()
      voice.stt.stop()
      voice.tts.stop()
      setStatus("idle")
    }
  })

  createEffect(() => {
    if (!props.open()) return
    if (status() !== "speaking") return
    const interval = window.setInterval(() => {
      if (!voice.tts.isSpeaking() && status() === "speaking") {
        window.clearInterval(interval)
        resumeListening()
      }
    }, 200)
    onCleanup(() => window.clearInterval(interval))
  })

  createEffect(
    on(voice.stt.stopReason, (reason) => {
      if (!props.open() || !reason || reason === "manual" || reason === "cleanup") return
      if (status() !== "listening") return
      resetSilence()
      setStatus("idle")
    }),
  )

  createEffect(() => {
    const ext = props.externalStatus?.()
    if (!ext) return
    if (ext === "thinking" && status() === "listening") {
      setStatus("thinking")
      voice.stt.stop()
    }
  })

  const handleClose = () => {
    resetSilence()
    voice.stt.stop()
    voice.tts.stop()
    props.onClose()
  }

  const toggleMute = () => {
    if (status() === "listening") {
      voice.stt.stop()
      setStatus("idle")
    } else {
      resumeListening()
    }
  }

  return (
    <Show when={props.open()}>
      <div
        class="fixed inset-0 z-[2147483630] flex flex-col items-center justify-center gap-10 bg-black/80 p-8 backdrop-blur-sm"
        role="dialog"
        aria-modal="true"
        aria-label="Live voice chat"
      >
        <button
          type="button"
          class="absolute top-6 right-6 flex h-10 w-10 items-center justify-center rounded-full border border-white/15 text-white/85 hover:bg-white/10"
          onClick={handleClose}
          aria-label="Close voice chat"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M6 6l12 12M18 6l-12 12" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
          </svg>
        </button>

        <VoiceOrb status={status()} />

        <div class="flex max-w-xl flex-col items-center gap-2 text-center">
          <p class="type-label text-white/95">{statusCopy(status())}</p>
          <Show when={pending() || voice.stt.interim()}>
            <p class="text-16-regular text-white/85">
              {pending()}
              <Show when={voice.stt.interim()}>
                {" "}
                <span class="text-white/55">{voice.stt.interim()}</span>
              </Show>
            </p>
          </Show>
          <Show when={lastReply()}>
            <p class="type-body text-white/65" aria-live="polite">
              {lastReply()}
            </p>
          </Show>
          <Show when={error()}>
            <p class="text-13-regular text-red-400" role="alert">
              {error()}
            </p>
          </Show>
        </div>

        <div class="flex items-center gap-4">
          <button
            type="button"
            class="flex h-14 w-14 items-center justify-center rounded-full border border-white/15 text-white/85 transition-colors hover:bg-white/10"
            onClick={toggleMute}
            aria-label={status() === "listening" ? "Mute" : "Unmute"}
            aria-pressed={status() === "listening"}
          >
            <Show
              when={status() === "listening"}
              fallback={
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path d="M3 3l18 18" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
                  <rect x="9" y="3" width="6" height="12" rx="3" stroke="currentColor" stroke-width="1.6" />
                </svg>
              }
            >
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <rect x="9" y="3" width="6" height="12" rx="3" stroke="currentColor" stroke-width="1.6" />
                <path d="M6 11a6 6 0 0 0 12 0" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
                <path d="M12 17v4M9 21h6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
              </svg>
            </Show>
          </button>
          <button
            type="button"
            class="flex h-14 w-14 items-center justify-center rounded-full bg-red-500 text-white transition-colors hover:bg-red-600"
            onClick={handleClose}
            aria-label="End voice chat"
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path
                d="M3 10.5c6-4 12-4 18 0l-1.5 3c-1-.5-2-.8-3-1v-2c-3-1-6-1-9 0v2c-1 .2-2 .5-3 1L3 10.5Z"
                fill="currentColor"
              />
            </svg>
          </button>
        </div>
      </div>
    </Show>
  )
}

function statusCopy(s: LiveVoiceStatus): string {
  switch (s) {
    case "listening":
      return "Listening…"
    case "thinking":
      return "Thinking…"
    case "speaking":
      return "Speaking…"
    default:
      return "Paused — tap the mic to resume"
  }
}

function VoiceOrb(props: { status: LiveVoiceStatus }) {
  const color = () => {
    switch (props.status) {
      case "listening":
        return "#60a5fa"
      case "thinking":
        return "#c084fc"
      case "speaking":
        return "var(--ellmgate-primary, #3fbf8f)"
      default:
        return "#94a3b8"
    }
  }
  const pulse = () => props.status === "listening" || props.status === "speaking"
  return (
    <div class="relative flex h-48 w-48 items-center justify-center">
      <div
        class="absolute inset-0 rounded-full opacity-40 blur-2xl"
        style={{ background: color(), "will-change": "transform, opacity" }}
        classList={{ "animate-pulse": pulse() }}
      />
      <div
        class="relative h-36 w-36 rounded-full border border-white/10"
        style={{
          background: `radial-gradient(circle at 30% 30%, ${color()}, rgba(10, 16, 32, 0.9))`,
          "box-shadow": `0 0 60px ${color()}55`,
        }}
      />
    </div>
  )
}
