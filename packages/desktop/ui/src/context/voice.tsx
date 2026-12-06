import { createContext, onCleanup, useContext, type ParentProps } from "solid-js"
import { createSpeechRecognition, type SpeechRecognitionHandle } from "@ellmgate-ai/ui/hooks/speech-recognition"
import { createTTS, type TTSHandle } from "@/utils/tts"
import { createAudioRecorder, type AudioRecorderHandle, type RecordedAudio } from "@/utils/audio-recorder"

export const VOICE_FINAL_EVENT = "ellmgate:voice-final"
export const VOICE_INTERIM_EVENT = "ellmgate:voice-interim"
export const VOICE_TTS_END_EVENT = "ellmgate:voice-tts-end"

export type VoiceFinalDetail = { text: string }
export type VoiceInterimDetail = { text: string }

export type VoiceContextValue = {
  stt: SpeechRecognitionHandle & { toggle: () => void }
  tts: TTSHandle
  recorder: AudioRecorderHandle & {
    recordOnce: () => Promise<RecordedAudio>
  }
  requestMicStream: () => Promise<MediaStream>
  releaseMicStream: () => void
}

const VoiceContext = createContext<VoiceContextValue>()

type StoppableTrack = { stop: () => void }
type ReleasableMicStream = { getTracks: () => readonly StoppableTrack[] }

export function createAnalyserMicStreamController<TStream extends ReleasableMicStream>(opts: {
  getRecorderStream: () => TStream | undefined
  getUserMedia: () => Promise<TStream>
}) {
  let analyserStream: TStream | undefined
  let pendingStreamRequest: Promise<TStream> | undefined
  let releaseGeneration = 0
  let pendingStreamGeneration = 0

  const stopStream = (stream: TStream) => {
    stream.getTracks().forEach((track) => track.stop())
  }

  const requestMicStream = async (): Promise<TStream> => {
    const recorderStream = opts.getRecorderStream()
    if (recorderStream) return recorderStream

    if (analyserStream) return analyserStream

    if (pendingStreamRequest) return pendingStreamRequest

    const requestGeneration = releaseGeneration
    const requestPendingGeneration = pendingStreamGeneration + 1
    pendingStreamGeneration = requestPendingGeneration

    pendingStreamRequest = opts
      .getUserMedia()
      .then((stream) => {
        if (pendingStreamGeneration === requestPendingGeneration) pendingStreamRequest = undefined
        if (requestGeneration !== releaseGeneration) {
          stopStream(stream)
          throw new Error("Microphone stream request was cancelled")
        }
        analyserStream = stream
        return stream
      })
      .catch((err: unknown) => {
        if (pendingStreamGeneration === requestPendingGeneration) pendingStreamRequest = undefined
        throw err
      })

    return pendingStreamRequest
  }

  const releaseMicStream = () => {
    releaseGeneration++
    pendingStreamGeneration++
    pendingStreamRequest = undefined
    const stream = analyserStream
    analyserStream = undefined
    if (stream) stopStream(stream)
  }

  return {
    requestMicStream,
    releaseMicStream,
  }
}

function buildVoiceContext(): VoiceContextValue {
  const stt = createSpeechRecognition({
    onFinal: (text) => {
      if (typeof window === "undefined") return
      window.dispatchEvent(new CustomEvent<VoiceFinalDetail>(VOICE_FINAL_EVENT, { detail: { text } }))
    },
    onInterim: (text) => {
      if (typeof window === "undefined") return
      window.dispatchEvent(new CustomEvent<VoiceInterimDetail>(VOICE_INTERIM_EVENT, { detail: { text } }))
    },
  })

  const tts = createTTS({
    onEnd: () => {
      if (typeof window === "undefined") return
      window.dispatchEvent(new CustomEvent(VOICE_TTS_END_EVENT))
    },
  })

  let pendingResolve: ((audio: RecordedAudio) => void) | null = null
  let pendingReject: ((err: Error) => void) | null = null

  const baseRecorder = createAudioRecorder({
    onRecorded: (audio) => {
      const resolve = pendingResolve
      pendingResolve = null
      pendingReject = null
      resolve?.(audio)
    },
    onError: (err) => {
      const reject = pendingReject
      pendingResolve = null
      pendingReject = null
      reject?.(err)
    },
  })

  const recordOnce = () =>
    new Promise<RecordedAudio>((resolve, reject) => {
      if (pendingResolve) {
        reject(new Error("a recording is already in progress"))
        return
      }
      pendingResolve = resolve
      pendingReject = reject
      void baseRecorder.start().catch((err: unknown) => {
        const e = err instanceof Error ? err : new Error(String(err))
        pendingResolve = null
        pendingReject = null
        reject(e)
      })
    })

  const toggle = () => {
    if (stt.isListening()) stt.stop()
    else stt.start()
  }

  const micStreamController = createAnalyserMicStreamController<MediaStream>({
    getRecorderStream: () => baseRecorder.getStream(),
    getUserMedia: () => navigator.mediaDevices.getUserMedia({ audio: true }),
  })
  onCleanup(() => micStreamController.releaseMicStream())

  return {
    stt: { ...stt, toggle },
    tts,
    recorder: { ...baseRecorder, recordOnce },
    requestMicStream: micStreamController.requestMicStream,
    releaseMicStream: micStreamController.releaseMicStream,
  }
}

export function VoiceProvider(props: ParentProps) {
  const value = buildVoiceContext()
  return <VoiceContext.Provider value={value}>{props.children}</VoiceContext.Provider>
}

export function useVoice(): VoiceContextValue {
  const ctx = useContext(VoiceContext)
  if (!ctx) throw new Error("useVoice must be used within a VoiceProvider")
  return ctx
}

export function useVoiceOptional(): VoiceContextValue | undefined {
  return useContext(VoiceContext)
}
