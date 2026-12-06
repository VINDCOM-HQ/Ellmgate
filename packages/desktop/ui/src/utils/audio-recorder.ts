import { onCleanup } from "solid-js"
import { createStore } from "solid-js/store"

export type RecordedAudio = {
  blob: Blob
  dataUrl: string
  mime: string
  filename: string
  durationMs: number
}

type RecorderOptions = {
  onError?: (err: Error) => void
  onRecorded?: (audio: RecordedAudio) => void
}

const preferredMimeTypes = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg;codecs=opus",
  "audio/ogg",
  "audio/mp4",
  "audio/mpeg",
]

const pickMimeType = (): string | undefined => {
  if (typeof MediaRecorder === "undefined") return undefined
  for (const type of preferredMimeTypes) {
    if (MediaRecorder.isTypeSupported(type)) return type
  }
  return undefined
}

const blobToDataUrl = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error ?? new Error("FileReader failed"))
    reader.readAsDataURL(blob)
  })

const extensionFor = (mime: string): string => {
  if (mime.includes("webm")) return "webm"
  if (mime.includes("ogg")) return "ogg"
  if (mime.includes("mp4")) return "m4a"
  if (mime.includes("mpeg")) return "mp3"
  if (mime.includes("wav")) return "wav"
  return "bin"
}

const baseMime = (mime: string): string => mime.split(";")[0] ?? mime

export function createAudioRecorder(opts: RecorderOptions = {}) {
  const [store, setStore] = createStore({
    isRecording: false,
    isSupported: typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && !!pickMimeType(),
    elapsedMs: 0,
  })

  let recorder: MediaRecorder | undefined
  let stream: MediaStream | undefined
  let chunks: Blob[] = []
  let startedAt = 0
  let timer: number | undefined

  const clearTimer = () => {
    if (timer === undefined) return
    window.clearInterval(timer)
    timer = undefined
  }

  const stopStream = () => {
    stream?.getTracks().forEach((track) => track.stop())
    stream = undefined
  }

  const cleanup = () => {
    clearTimer()
    stopStream()
    recorder = undefined
    chunks = []
    setStore("isRecording", false)
    setStore("elapsedMs", 0)
  }

  const start = async () => {
    if (store.isRecording) return
    if (!store.isSupported) {
      opts.onError?.(new Error("Audio recording is not supported in this environment"))
      return
    }
    const mime = pickMimeType()
    if (!mime) {
      opts.onError?.(new Error("No supported audio MIME type available"))
      return
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch (err) {
      opts.onError?.(err instanceof Error ? err : new Error(String(err)))
      return
    }
    chunks = []
    recorder = new MediaRecorder(stream, { mimeType: mime })
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) chunks.push(event.data)
    }
    recorder.onerror = (event) => {
      const err = (event as unknown as { error?: Error }).error
      opts.onError?.(err instanceof Error ? err : new Error("MediaRecorder error"))
      cleanup()
    }
    recorder.onstop = async () => {
      const durationMs = Date.now() - startedAt
      const collected = chunks.slice()
      const resolvedMime = baseMime(recorder?.mimeType || mime)
      cleanup()
      if (collected.length === 0) {
        opts.onError?.(new Error("No audio captured"))
        return
      }
      const blob = new Blob(collected, { type: resolvedMime })
      try {
        const dataUrl = await blobToDataUrl(blob)
        const filename = `voice-note-${new Date().toISOString().replace(/[:.]/g, "-")}.${extensionFor(resolvedMime)}`
        opts.onRecorded?.({ blob, dataUrl, mime: resolvedMime, filename, durationMs })
      } catch (err) {
        opts.onError?.(err instanceof Error ? err : new Error(String(err)))
      }
    }
    startedAt = Date.now()
    setStore("elapsedMs", 0)
    setStore("isRecording", true)
    recorder.start(250)
    timer = window.setInterval(() => {
      setStore("elapsedMs", Date.now() - startedAt)
    }, 200)
  }

  const stop = () => {
    if (!store.isRecording) return
    try {
      recorder?.stop()
    } catch {
      cleanup()
    }
  }

  const cancel = () => {
    if (!store.isRecording) {
      cleanup()
      return
    }
    if (recorder) recorder.onstop = null
    try {
      recorder?.stop()
    } catch {}
    opts.onError?.(new Error("Recording cancelled"))
    cleanup()
  }

  onCleanup(() => {
    cancel()
  })

  return {
    isSupported: () => store.isSupported,
    isRecording: () => store.isRecording,
    elapsedMs: () => store.elapsedMs,
    start,
    stop,
    cancel,
    getStream: (): MediaStream | undefined => stream,
  }
}

export type AudioRecorderHandle = ReturnType<typeof createAudioRecorder>

export function formatElapsedMs(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  const mm = Math.floor(total / 60)
    .toString()
    .padStart(2, "0")
  const ss = (total % 60).toString().padStart(2, "0")
  return `${mm}:${ss}`
}
