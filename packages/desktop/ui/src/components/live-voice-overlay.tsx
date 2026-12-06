import { Show, createEffect, createSignal, on, onCleanup, onMount, untrack } from "solid-js"
import { createStore } from "solid-js/store"
import { CONTINUOUS_LISTENING, type StopReason } from "@ellmgate-ai/ui/hooks/speech-recognition"
import { useVoice, VOICE_FINAL_EVENT, VOICE_INTERIM_EVENT, VOICE_TTS_END_EVENT } from "@/context/voice"
import { createAudioAnalyser, type AudioAnalysisData } from "@/utils/audio-analyser"
import { createPushToTalk } from "@/utils/push-to-talk"
import { StoreScope, createStoredState } from "@/utils/stored-state"
import { useHost } from "@/context/host/host-bridge"
import { VoiceOrb } from "./voice-orb"
import { VoiceTranscript, type VoiceTranscriptEntry } from "./voice-transcript"
import { VoiceSettingsPanel, type VoicePreferences } from "./voice-settings-panel"

export type LiveVoiceStatus = "idle" | "listening" | "thinking" | "speaking"

export type LiveVoiceOverlayProps = {
  open: () => boolean
  onClose: () => void
  onSpeakPrompt: (prompt: string) => Promise<string>
  externalStatus?: () => "idle" | "thinking"
}

const AUTO_SUBMIT_PAUSE_MS = 1200
const MIN_UTTERANCE_CHARS = 2
const MIN_INTERRUPT_CHARS = 3
const INTERRUPT_DEBOUNCE_MS = 200
const PAUSING_STOP_REASONS: ReadonlySet<StopReason> = new Set(["hidden", "blur", "silence", "max-duration", "error"])

export function LiveVoiceOverlay(props: LiveVoiceOverlayProps) {
  const voice = useVoice()
  const analyser = createAudioAnalyser()
  useHost()
  const [prefs, setPrefs] = createStoredState(
    StoreScope.app("voice-prefs.v1"),
    createStore<VoicePreferences>({ inputMode: "hands-free", voiceURI: "", rate: 1 }),
  )

  const [status, setStatus] = createSignal<LiveVoiceStatus>("idle")
  const [pending, setPending] = createSignal("")
  const [error, setError] = createSignal<string | null>(null)
  const [settingsOpen, setSettingsOpen] = createSignal(false)
  const [transcript, setTranscript] = createSignal<readonly VoiceTranscriptEntry[]>([])
  const [analyserData, setAnalyserData] = createSignal<AudioAnalysisData | undefined>(undefined)

  let silenceTimer: number | undefined
  let ttsStartedAt = 0
  let overlayRef: HTMLDivElement | undefined
  let analyserFrame = 0
  let tearingDown = false
  let micGeneration = 0
  let submitGeneration = 0

  const listen = () => {
    voice.stt.start(CONTINUOUS_LISTENING)
    if (!untrack(voice.stt.isListening) && untrack(status) === "listening") setStatus("idle")
  }

  const resetSilence = () => {
    if (silenceTimer !== undefined) window.clearTimeout(silenceTimer)
    silenceTimer = undefined
  }

  const armSilence = () => {
    if (prefs.inputMode === "push-to-talk") return
    if (status() !== "listening") return
    resetSilence()
    silenceTimer = window.setTimeout(() => {
      const text = pending().trim()
      if (text.length < MIN_UTTERANCE_CHARS) return
      void submit(text)
    }, AUTO_SUBMIT_PAUSE_MS)
  }

  const submit = async (text: string) => {
    const submittedText = text.trim()
    if (!props.open() || tearingDown) return
    const activeSubmitGeneration = submitGeneration

    resetSilence()
    setPending("")
    voice.stt.stop()
    setStatus("thinking")

    try {
      const reply = await props.onSpeakPrompt(submittedText)
      if (!props.open() || tearingDown || activeSubmitGeneration !== submitGeneration) return

      const now = Date.now()
      setTranscript((prev) => [
        ...prev,
        { id: crypto.randomUUID(), role: "user", text: submittedText, timestamp: now },
        { id: crypto.randomUUID(), role: "assistant", text: reply || "(no response)", timestamp: now },
      ])

      if (reply && voice.tts.isSupported()) {
        setStatus("speaking")
        ttsStartedAt = Date.now()
        voice.tts.speak(reply)
        listen()
      } else {
        resumeListening()
      }
    } catch (err) {
      if (!props.open() || tearingDown || activeSubmitGeneration !== submitGeneration) return
      setError(err instanceof Error ? err.message : "Something went wrong")
      resumeListening()
    }
  }

  const resumeListening = () => {
    setStatus("listening")
    listen()
  }

  const ptt = createPushToTalk({
    onPressStart: () => {
      if (tearingDown) return
      if (status() === "speaking") {
        voice.tts.stop()
      }
      setPending("")
      setStatus("listening")
      listen()
    },
    onPressEnd: () => {
      voice.stt.stop()
      if (tearingDown) return
      const text = pending().trim()
      if (text.length >= MIN_UTTERANCE_CHARS) {
        void submit(text)
      } else {
        setStatus("idle")
      }
    },
    containerRef: () => overlayRef,
  })

  const startAnalyserLoop = () => {
    const tick = () => {
      if (!props.open()) return
      setAnalyserData(analyser.sample())
      analyserFrame = requestAnimationFrame(tick)
    }
    analyserFrame = requestAnimationFrame(tick)
  }

  const stopAnalyserLoop = () => {
    if (analyserFrame) {
      cancelAnimationFrame(analyserFrame)
      analyserFrame = 0
    }
    setAnalyserData(undefined)
  }

  const teardownVoiceSession = (setIdle: boolean) => {
    tearingDown = true
    micGeneration++
    submitGeneration++
    resetSilence()
    voice.stt.stop()
    voice.tts.stop()
    ptt.deactivate()
    analyser.disconnect()
    voice.releaseMicStream()
    stopAnalyserLoop()
    if (setIdle) setStatus("idle")
  }

  onMount(() => {
    const onFinal = (e: Event) => {
      if (!props.open() || tearingDown) return
      const chunk = (e as CustomEvent<{ text: string }>).detail?.text?.trim()
      if (!chunk) return

      if (status() === "speaking") {
        const timeSinceTTS = Date.now() - ttsStartedAt
        if (timeSinceTTS < INTERRUPT_DEBOUNCE_MS) return
        if (chunk.length < MIN_INTERRUPT_CHARS) return
        voice.tts.stop()
        setStatus("listening")
      }

      setPending((p) => (p ? `${p} ${chunk}` : chunk))
      armSilence()
    }

    const onInterim = () => {
      if (!props.open() || tearingDown) return
      if (status() === "listening") armSilence()
    }

    const onTTSEnd = () => {
      if (!props.open() || tearingDown) return
      if (status() === "speaking") {
        resumeListening()
      }
    }

    window.addEventListener(VOICE_FINAL_EVENT, onFinal)
    window.addEventListener(VOICE_INTERIM_EVENT, onInterim)
    window.addEventListener(VOICE_TTS_END_EVENT, onTTSEnd)
    onCleanup(() => {
      window.removeEventListener(VOICE_FINAL_EVENT, onFinal)
      window.removeEventListener(VOICE_INTERIM_EVENT, onInterim)
      window.removeEventListener(VOICE_TTS_END_EVENT, onTTSEnd)
    })
  })

  const connectMicAsync = (gen: number) => {
    voice
      .requestMicStream()
      .then((stream) => {
        if (gen === micGeneration && props.open() && !tearingDown) {
          analyser.connect(stream)
          startAnalyserLoop()
        }
      })
      .catch(() => {})
  }

  createEffect(
    on(props.open, (isOpen) => {
      if (isOpen) {
        tearingDown = false
        setError(null)
        setPending("")
        setTranscript([])
        setSettingsOpen(false)

        voice.tts.setVoiceURI(prefs.voiceURI)
        voice.tts.setRate(prefs.rate)

        if (prefs.inputMode === "push-to-talk") {
          ptt.activate()
          setStatus("idle")
        } else {
          ptt.deactivate()
          setStatus("listening")
          listen()
        }

        micGeneration++
        connectMicAsync(micGeneration)
      } else {
        teardownVoiceSession(true)
      }
    }),
  )

  createEffect(
    on(voice.stt.stopReason, (reason) => {
      if (!props.open() || tearingDown || !reason || !PAUSING_STOP_REASONS.has(reason)) return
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

  createEffect(
    on(
      () => prefs.inputMode,
      (inputMode) => {
        if (!untrack(props.open)) return
        applyInputMode(inputMode)
      },
      { defer: true },
    ),
  )

  const applyInputMode = (inputMode: VoicePreferences["inputMode"]) => {
    if (inputMode === "push-to-talk") {
      ptt.activate()
      if (status() === "listening") {
        voice.stt.stop()
        setStatus("idle")
      }
    } else {
      ptt.deactivate()
      if (status() === "idle") {
        resumeListening()
      }
    }
  }

  onCleanup(() => {
    teardownVoiceSession(false)
  })

  onMount(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && props.open()) {
        e.preventDefault()
        handleClose()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    onCleanup(() => window.removeEventListener("keydown", onKeyDown))
  })

  const handleClose = () => {
    props.onClose()
  }

  const toggleMute = () => {
    if (status() === "listening") {
      voice.stt.stop()
      setStatus("idle")
    } else if (status() === "idle") {
      resumeListening()
    }
  }

  const handlePrefsChange = (update: Partial<VoicePreferences>) => {
    if (update.inputMode !== undefined) setPrefs("inputMode", update.inputMode)
    if (update.voiceURI !== undefined) {
      setPrefs("voiceURI", update.voiceURI)
      voice.tts.setVoiceURI(update.voiceURI)
    }
    if (update.rate !== undefined) {
      setPrefs("rate", update.rate)
      voice.tts.setRate(update.rate)
    }
  }

  const statusText = (): string => {
    if (prefs.inputMode === "push-to-talk" && status() === "idle") {
      return "Hold Space to talk"
    }
    if (ptt.isHolding()) return "Listening..."
    switch (status()) {
      case "listening":
        return "Listening..."
      case "thinking":
        return "Thinking..."
      case "speaking":
        return "Speaking..."
      default:
        return "Paused — tap the mic to resume"
    }
  }

  return (
    <Show when={props.open()}>
      <div
        ref={overlayRef}
        class="flex w-full flex-col overflow-hidden rounded-2xl bg-card ring-1 ring-border/60"
        role="region"
        aria-label="Live voice chat"
        tabIndex={-1}
      >
        <div class="flex items-center gap-3 px-4 py-3">
          <VoiceOrb status={status()} analyserData={analyserData} size={40} />
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <p class="truncate type-label-sm text-foreground">{statusText()}</p>
            <Show when={error()}>
              <p class="truncate type-body-sm text-xs text-destructive" role="alert">
                {error()}
              </p>
            </Show>
            <Show when={pending() || voice.stt.interim()}>
              <p class="truncate type-body-sm text-muted-foreground italic">{pending() || voice.stt.interim()}</p>
            </Show>
          </div>
        </div>

        <Show when={transcript().length > 0}>
          <div class="max-h-[160px] overflow-y-auto border-t border-border/40 px-3 py-2">
            <VoiceTranscript
              entries={transcript()}
              pendingText={pending() || undefined}
              interimText={voice.stt.interim() || undefined}
            />
          </div>
        </Show>

        <VoiceSettingsPanel
          open={settingsOpen()}
          prefs={prefs}
          onPrefsChange={handlePrefsChange}
          onClose={() => setSettingsOpen(false)}
        />

        <div class="flex items-center gap-2 border-t border-border/40 px-3 py-2">
          <button
            type="button"
            class="flex h-7 w-7 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-hover"
            onClick={() => setSettingsOpen((v) => !v)}
            aria-label="Voice settings"
            aria-expanded={settingsOpen()}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z" stroke="currentColor" stroke-width="1.5" />
              <path
                d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"
                stroke="currentColor"
                stroke-width="1.5"
              />
            </svg>
          </button>

          <button
            type="button"
            class="flex h-7 w-7 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-hover"
            onClick={toggleMute}
            aria-label={status() === "listening" ? "Mute" : "Unmute"}
            aria-pressed={status() === "listening"}
          >
            <Show
              when={status() === "listening" || ptt.isHolding()}
              fallback={
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path d="M3 3l18 18" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
                  <rect x="9" y="3" width="6" height="12" rx="3" stroke="currentColor" stroke-width="1.6" />
                </svg>
              }
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <rect x="9" y="3" width="6" height="12" rx="3" stroke="currentColor" stroke-width="1.6" />
                <path d="M6 11a6 6 0 0 0 12 0" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
                <path d="M12 17v4M9 21h6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
              </svg>
            </Show>
          </button>

          <div class="flex-1" />

          <button
            type="button"
            class="flex h-8 items-center gap-1.5 rounded-full bg-destructive/90 px-3 type-label-sm text-destructive-foreground transition-colors hover:bg-destructive"
            onClick={handleClose}
            aria-label="End voice chat"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path
                d="M3 10.5c6-4 12-4 18 0l-1.5 3c-1-.5-2-.8-3-1v-2c-3-1-6-1-9 0v2c-1 .2-2 .5-3 1L3 10.5Z"
                fill="currentColor"
              />
            </svg>
            End
          </button>
        </div>
      </div>
    </Show>
  )
}
