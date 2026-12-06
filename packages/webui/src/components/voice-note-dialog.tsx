import { Show, createSignal, onCleanup, onMount } from "solid-js"
import { useVoice } from "@/context/voice"
import { formatElapsedMs, type RecordedAudio } from "@/utils/audio-recorder"

export type VoiceNoteSubmitPayload = {
  transcript: string
  audio: RecordedAudio | null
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
  let recordingResolve: ((audio: RecordedAudio) => void) | null = null
  let recordingReject: ((err: Error) => void) | null = null

  onMount(() => {
    const onFinal = (e: Event) => {
      const detail = (e as CustomEvent<{ text: string }>).detail
      if (!detail?.text) return
      setTranscript((t) => (t ? `${t} ${detail.text}`.trim() : detail.text.trim()))
    }
    const onInterim = (_: Event) => {}
    window.addEventListener("ellmgate:voice-final", onFinal)
    window.addEventListener("ellmgate:voice-interim", onInterim)
    onCleanup(() => {
      window.removeEventListener("ellmgate:voice-final", onFinal)
      window.removeEventListener("ellmgate:voice-interim", onInterim)
    })
  })

  const beginRecording = async () => {
    setError(null)
    setTranscript("")
    setProcessing(false)
    const started = new Promise<RecordedAudio>((resolve, reject) => {
      recordingResolve = resolve
      recordingReject = reject
    })
    try {
      voice.stt.start()
      const audio = await voice.recorder.recordOnce()
      recordingResolve?.(audio)
      return started
    } catch (err) {
      const e = err instanceof Error ? err : new Error(String(err))
      setError(e.message)
      recordingReject?.(e)
      return null
    }
  }

  let lastOpen = false
  const tick = () => {
    const next = props.open()
    if (next === lastOpen) return
    lastOpen = next
    if (next) {
      void beginRecording()
    } else {
      voice.stt.stop()
      voice.recorder.cancel()
      recordingResolve = null
      recordingReject = null
    }
  }
  onMount(() => {
    const interval = window.setInterval(tick, 50)
    onCleanup(() => window.clearInterval(interval))
  })

  const handleCancel = () => {
    voice.stt.stop()
    voice.recorder.cancel()
    props.onClose()
  }

  const handleSubmit = async () => {
    if (processing()) return
    setProcessing(true)
    voice.stt.stop()
    voice.recorder.stop()

    const audio = await Promise.race<RecordedAudio | null>([
      new Promise<RecordedAudio>((resolve) => {
        recordingResolve = (a) => {
          recordingResolve = null
          resolve(a)
        }
      }),
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 1500)),
    ])

    const finalTranscript = transcript().trim()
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
        class="fixed inset-0 z-[2147483630] flex items-end justify-center bg-black/40 p-4 sm:items-center"
        role="dialog"
        aria-modal="true"
        aria-label="Record voice note"
        onClick={(e) => {
          if (e.target === e.currentTarget) handleCancel()
        }}
      >
        <div
          class="w-full max-w-lg rounded-[var(--webui-composer-radius)] border border-border-strong bg-[var(--webui-composer-bg)] p-6 shadow-2xl"
          style={{ "box-shadow": "var(--webui-composer-shadow)" }}
        >
          <header class="mb-4 flex items-center justify-between gap-3">
            <div class="flex items-center gap-3">
              <div
                class="flex h-10 w-10 items-center justify-center rounded-full transition-colors"
                classList={{
                  "bg-red-500/20": voice.recorder.isRecording(),
                  "bg-[var(--webui-hover-subtle)]": !voice.recorder.isRecording(),
                }}
                aria-hidden="true"
              >
                <div
                  class="h-3 w-3 rounded-full bg-red-400"
                  classList={{ "animate-pulse": voice.recorder.isRecording() }}
                />
              </div>
              <div>
                <h2 class="type-label text-foreground">Voice note</h2>
                <p class="type-body-sm text-subtle-foreground">
                  <Show
                    when={voice.recorder.isRecording()}
                    fallback={<span>{processing() ? "Processing…" : "Preparing…"}</span>}
                  >
                    Recording · {formatElapsedMs(voice.recorder.elapsedMs())}
                  </Show>
                </p>
              </div>
            </div>
            <button
              type="button"
              class="rounded-md px-2 py-1 type-body-sm text-subtle-foreground hover:bg-[var(--webui-hover-subtle)] hover:text-foreground"
              onClick={handleCancel}
              aria-label="Cancel recording"
            >
              Cancel
            </button>
          </header>

          <div
            class="min-h-[96px] max-h-[40dvh] overflow-auto rounded-xl border border-border bg-(--webui-surface-strong) p-4 type-body leading-snug text-foreground"
            aria-live="polite"
          >
            <Show
              when={transcript() || voice.stt.interim()}
              fallback={
                <p class="text-subtle-foreground">
                  Start speaking — your words appear here. Press Send when you're done.
                </p>
              }
            >
              <p class="whitespace-pre-wrap">
                {transcript()}
                <Show when={voice.stt.interim()}>
                  {" "}
                  <span class="text-subtle-foreground">{voice.stt.interim()}</span>
                </Show>
              </p>
            </Show>
          </div>

          <Show when={error()}>
            <p class="mt-3 type-body-sm text-red-400" role="alert">
              {error()}
            </p>
          </Show>

          <div class="mt-5 flex items-center justify-end gap-2">
            <button
              type="button"
              class="rounded-lg border border-border-strong px-4 py-2 text-13-regular text-foreground hover:bg-[var(--webui-hover-subtle)]"
              onClick={handleCancel}
              disabled={processing()}
            >
              Discard
            </button>
            <button
              type="button"
              class="rounded-lg bg-[color:var(--webui-accent)] px-4 py-2 text-13-medium text-[color:var(--webui-accent-fg)] transition-colors hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
              onClick={() => void handleSubmit()}
              disabled={processing() || (!transcript() && !voice.stt.interim())}
            >
              {processing() ? "Sending…" : "Send"}
            </button>
          </div>
        </div>
      </div>
    </Show>
  )
}
