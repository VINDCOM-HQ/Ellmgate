import { onCleanup } from "solid-js"
import { createStore } from "solid-js/store"

export type RecordedAudio = {
  blob: Blob
  dataUrl: string
  mime: string
  filename: string
  durationMs: number
}

export type AudioRecorderOptions = {
  onError?: (err: Error) => void
  onRecorded?: (audio: RecordedAudio) => void
}

export type AudioRecorderHandle = {
  isSupported: () => boolean
  isRecording: () => boolean
  elapsedMs: () => number
  start: () => Promise<void>
  stop: () => void
  cancel: () => void
}

const preferredMimeTypes = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg;codecs=opus",
  "audio/ogg",
  "audio/mp4",
  "audio/mpeg",
]

function pickMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined
  for (const type of preferredMimeTypes) {
    if (MediaRecorder.isTypeSupported(type)) return type
  }
  return undefined
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error ?? new Error("FileReader failed"))
    reader.readAsDataURL(blob)
  })
}

function extensionFor(mime: string): string {
  if (mime.includes("webm")) return "webm"
  if (mime.includes("ogg")) return "ogg"
  if (mime.includes("mp4")) return "m4a"
  if (mime.includes("mpeg")) return "mp3"
  if (mime.includes("wav")) return "wav"
  return "bin"
}

function baseMime(mime: string): string {
  return mime.split(";")[0] ?? mime
}

export function createAudioRecorder(opts: AudioRecorderOptions = {}): AudioRecorderHandle {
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
  let isStarting = false
  let startCancelled = false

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
    if (isStarting) {
      if (startCancelled) opts.onError?.(new Error("Audio recording is already in progress"))
      return
    }
    if (!store.isSupported) {
      opts.onError?.(new Error("Audio recording is not supported in this environment"))
      return
    }
    const mime = pickMimeType()
    if (!mime) {
      opts.onError?.(new Error("No supported audio MIME type available"))
      return
    }
    isStarting = true
    startCancelled = false
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch (err) {
      isStarting = false
      if (startCancelled) {
        startCancelled = false
        return
      }
      opts.onError?.(err instanceof Error ? err : new Error(String(err)))
      return
    }
    if (startCancelled) {
      stopStream()
      isStarting = false
      startCancelled = false
      return
    }
    isStarting = false
    chunks = []
    recorder = new MediaRecorder(stream, { mimeType: mime })
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) chunks.push(event.data)
    }
    recorder.onerror = (event) => {
      const err = (event as unknown as { error?: Error }).error
      if (recorder) {
        recorder.onstop = null
        recorder.onerror = null
      }
      cleanup()
      opts.onError?.(err instanceof Error ? err : new Error("MediaRecorder error"))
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
      if (isStarting) {
        const shouldNotify = !startCancelled
        startCancelled = true
        cleanup()
        if (shouldNotify) opts.onError?.(new Error("Recording cancelled"))
        return
      }
      cleanup()
      return
    }
    const activeRecorder = recorder
    if (activeRecorder) {
      activeRecorder.onstop = null
      activeRecorder.onerror = null
    }
    try {
      activeRecorder?.stop()
    } catch {}
    cleanup()
    opts.onError?.(new Error("Recording cancelled"))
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
  }
}

export function formatElapsedMs(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  const mm = Math.floor(total / 60)
    .toString()
    .padStart(2, "0")
  const ss = (total % 60).toString().padStart(2, "0")
  return `${mm}:${ss}`
}
