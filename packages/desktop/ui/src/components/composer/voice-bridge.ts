import { createSignal, onCleanup } from "solid-js"
import { VOICE_FINAL_EVENT, VOICE_INTERIM_EVENT, type VoiceFinalDetail } from "@/context/voice"

const detailText = (event: Event) => (event as CustomEvent<Partial<VoiceFinalDetail> | undefined>).detail?.text ?? ""

export function createVoiceBridge(onTranscript: (text: string) => void) {
  const [noteOpen, setNoteOpen] = createSignal(false)
  const [liveOpen, setLiveOpen] = createSignal(false)
  const [interim, setInterim] = createSignal("")

  const composerListening = () => !noteOpen() && !liveOpen()

  const onFinal = (event: Event) => {
    if (!composerListening()) return
    const text = detailText(event)
    if (text) onTranscript(text)
  }

  const onInterim = (event: Event) => {
    setInterim(composerListening() ? detailText(event) : "")
  }

  if (typeof window !== "undefined") {
    window.addEventListener(VOICE_FINAL_EVENT, onFinal)
    window.addEventListener(VOICE_INTERIM_EVENT, onInterim)
    onCleanup(() => {
      window.removeEventListener(VOICE_FINAL_EVENT, onFinal)
      window.removeEventListener(VOICE_INTERIM_EVENT, onInterim)
    })
  }

  return {
    interim,
    noteOpen,
    liveOpen,
    openNote: () => {
      setInterim("")
      setNoteOpen(true)
    },
    closeNote: () => {
      setNoteOpen(false)
      setInterim("")
    },
    openLive: () => {
      setInterim("")
      setLiveOpen(true)
    },
    closeLive: () => setLiveOpen(false),
  }
}
