import { Show, createEffect, createSignal, on, onCleanup, onMount } from "solid-js"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { useVoice, VOICE_FINAL_EVENT } from "@/context/voice"
import { formatElapsedMs, type RecordedAudio } from "@/utils/audio-recorder"

export type VoiceNoteSubmitPayload = {
  transcript: string
  audio?: RecordedAudio
}

export type VoiceNoteDialogProps = {
  open: () => boolean
  onClose: () => void
  onSubmit: (payload: VoiceNoteSubmitPayload) => void
}

export function VoiceNoteDialog(props: VoiceNoteDialogProps) {
  const voice = useVoice()
  const [transcript, setTranscript] = createSignal("")
  const [error, setError] = createSignal<string | null>(null)
  const [processing, setProcessing] = createSignal(false)
  const [pendingAudio, setPendingAudio] = createSignal<Promise<RecordedAudio> | null>(null)

  onMount(() => {
    const onFinal = (e: Event) => {
      const detail = (e as CustomEvent<{ text: string }>).detail
      if (!detail?.text) return
      setTranscript((t) => (t ? `${t} ${detail.text}`.trim() : detail.text.trim()))
    }
    window.addEventListener(VOICE_FINAL_EVENT, onFinal)
    onCleanup(() => window.removeEventListener(VOICE_FINAL_EVENT, onFinal))
  })

  const beginRecording = async () => {
    setError(null)
    setTranscript("")
    setProcessing(false)
    setPendingAudio(null)
    try {
      voice.stt.start()
      setPendingAudio(voice.recorder.recordOnce())
    } catch (err) {
      const e = err instanceof Error ? err : new Error(String(err))
      setError(e.message)
    }
  }

  createEffect(
    on(props.open, (isOpen, prev) => {
      if (isOpen === prev) return
      if (isOpen) {
        void beginRecording()
      } else {
        voice.stt.stop()
        voice.recorder.cancel()
        setPendingAudio(null)
      }
    }),
  )

  const handleCancel = () => {
    voice.stt.stop()
    voice.recorder.cancel()
    setPendingAudio(null)
    props.onClose()
  }

  onMount(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && props.open()) {
        e.preventDefault()
        handleCancel()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    onCleanup(() => window.removeEventListener("keydown", onKeyDown))
  })

  const handleSubmit = async () => {
    if (processing()) return
    setProcessing(true)
    voice.stt.stop()
    voice.recorder.stop()

    const finalTranscript = transcript().trim()

    let audio: RecordedAudio | undefined
    const pending = pendingAudio()
    if (pending !== null) {
      try {
        audio = await pending
      } catch {
        audio = undefined
      }
    }

    if (!finalTranscript && !audio) {
      setError("No speech captured. Please try again.")
      setProcessing(false)
      return
    }

    props.onSubmit({ transcript: finalTranscript, audio })
    setProcessing(false)
  }

  return (
    <Show when={props.open()}>
      <div
        class="fixed inset-0 z-[9999] flex items-center justify-center bg-inverse/40 p-4"
        role="dialog"
        aria-modal="true"
        aria-label="Record voice note"
        onClick={(e) => {
          if (e.target === e.currentTarget) handleCancel()
        }}
      >
        <div class="w-full max-w-lg rounded-2xl border border-border bg-card p-6 shadow-float">
          <header class="mb-4 flex items-center justify-between gap-3">
            <div class="flex items-center gap-3">
              <div
                class="flex h-10 w-10 items-center justify-center rounded-full transition-colors"
                classList={{
                  "bg-destructive-soft": voice.recorder.isRecording(),
                  "bg-inset": !voice.recorder.isRecording(),
                }}
                aria-hidden="true"
              >
                <div
                  class="h-3 w-3 rounded-full bg-destructive"
                  classList={{ "animate-pulse": voice.recorder.isRecording() }}
                />
              </div>
              <div>
                <h2 class="type-label text-foreground">Voice note</h2>
                <p class="type-body-sm text-muted-foreground">
                  <Show
                    when={voice.recorder.isRecording()}
                    fallback={<span>{processing() ? "Processing..." : "Preparing..."}</span>}
                  >
                    Recording · {formatElapsedMs(voice.recorder.elapsedMs())}
                  </Show>
                </p>
              </div>
            </div>
            <Button look="quiet" size="sm" onClick={handleCancel} aria-label="Cancel recording">
              Cancel
            </Button>
          </header>

          <div
            class="min-h-[96px] max-h-[40dvh] overflow-auto rounded-xl border border-border bg-card p-4 type-body leading-snug text-foreground"
            aria-live="polite"
          >
            <Show
              when={transcript() || voice.stt.interim()}
              fallback={
                <p class="text-muted-foreground">
                  Start speaking — your words appear here. Press Send when you're done.
                </p>
              }
            >
              <p class="whitespace-pre-wrap">
                {transcript()}
                <Show when={voice.stt.interim()}>
                  {" "}
                  <span class="text-muted-foreground">{voice.stt.interim()}</span>
                </Show>
              </p>
            </Show>
          </div>

          <Show when={error()}>
            <p class="mt-3 type-body-sm text-destructive" role="alert">
              {error()}
            </p>
          </Show>

          <div class="mt-5 flex items-center justify-end gap-2">
            <Button look="quiet" size="lg" onClick={handleCancel} disabled={processing()}>
              Discard
            </Button>
            <Button
              look="filled"
              size="lg"
              onClick={handleSubmit}
              disabled={processing() || (!transcript() && !voice.stt.interim())}
            >
              {processing() ? "Sending..." : "Send"}
            </Button>
          </div>
        </div>
      </div>
    </Show>
  )
}
