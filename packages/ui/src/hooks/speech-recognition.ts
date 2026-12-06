import { onCleanup } from "solid-js"
import { createStore } from "solid-js/store"
import { joinSpeech, nextInterimStep, splitResults, unseenWords, type RecognitionResult } from "./speech-transcript"
import {
  DICTATION_LIMITS,
  createSessionGuard,
  createTimer,
  defaultPageSignals,
  type ListeningLimits,
  type PageSignals,
  type StopReason,
} from "./speech-session-guard"

export {
  CONTINUOUS_LISTENING,
  DICTATION_LIMITS,
  DICTATION_MAX_DURATION_MS,
  DICTATION_SILENCE_TIMEOUT_MS,
  type ListeningLimits,
  type PageSignals,
  type StopReason,
} from "./speech-session-guard"

type ResultBatch = { results: RecognitionResult[]; resultIndex: number }
type Listener<T> = ((payload: T) => void) | null

type Recognition = {
  continuous: boolean
  interimResults: boolean
  lang: string
  start(): void
  stop(): void
  onresult: Listener<ResultBatch>
  onerror: Listener<{ error: string }>
  onstart: Listener<void>
  onend: Listener<void>
}

type SpeechOptions = {
  lang?: string
  onFinal?: (text: string) => void
  onInterim?: (text: string) => void
  limits?: ListeningLimits
  page?: PageSignals
}

const SETTLE_MS = 250
const RESTART_MS = 150

const safely = (run: () => void) => {
  try {
    run()
  } catch {
    return
  }
}

type RecognitionHost = typeof globalThis & { webkitSpeechRecognition?: unknown; SpeechRecognition?: unknown }

function findRecognitionCtor(): (new () => Recognition) | undefined {
  const host: RecognitionHost = globalThis
  const candidate = host.webkitSpeechRecognition ?? host.SpeechRecognition
  if (typeof candidate !== "function") return undefined
  return candidate as new () => Recognition
}

function defaultLanguage(preferred: string | undefined) {
  if (preferred) return preferred
  return typeof navigator !== "undefined" ? navigator.language : "en-US"
}

export function createSpeechRecognition(opts?: SpeechOptions) {
  const Ctor = findRecognitionCtor()
  const [view, setView] = createStore({
    isRecording: false,
    isListening: false,
    stopReason: undefined as StopReason | undefined,
    committed: "",
    interim: "",
  })

  const live = {
    wanted: false,
    heard: "",
    hypothesis: "",
    shown: "",
    shrink: undefined as string | undefined,
  }
  const settle = createTimer()
  const restart = createTimer()
  const recognition = Ctor ? new Ctor() : undefined
  const defaultLimits = opts?.limits ?? DICTATION_LIMITS
  const guard = createSessionGuard({ page: opts?.page ?? defaultPageSignals(), onExpire: (reason) => halt(reason) })

  const announceInterim = (text: string) => opts?.onInterim?.(text)

  const forgetDisplay = () => {
    live.shown = ""
    live.shrink = undefined
  }

  const clearInterim = (announce: boolean) => {
    live.hypothesis = ""
    forgetDisplay()
    setView("interim", "")
    if (announce) announceInterim("")
  }

  const commit = (segment: string) => {
    const total = joinSpeech(view.committed, segment)
    if (total === view.committed) return
    setView("committed", total)
    opts?.onFinal?.(segment.trim())
  }

  const absorb = (segment: string) => {
    live.heard = joinSpeech(live.heard, segment)
    commit(segment)
    clearInterim(true)
  }

  const promoteHypothesis = () => {
    if (!live.hypothesis) return
    const fresh = unseenWords(live.heard, live.hypothesis)
    if (fresh) absorb(fresh)
    else live.hypothesis = ""
  }

  const show = (suffix: string, hypothesis: string) => {
    settle.cancel()
    live.hypothesis = hypothesis
    live.shown = suffix
    live.shrink = undefined
    setView("interim", suffix)
    announceInterim(suffix ? joinSpeech(view.committed, suffix) : "")
    if (!suffix) return
    settle.schedule(() => {
      if (live.hypothesis !== hypothesis) return
      const fresh = unseenWords(live.heard, live.hypothesis)
      if (fresh) absorb(fresh)
    }, SETTLE_MS)
  }

  const handleHypothesis = (hypothesis: string) => {
    if (!hypothesis) {
      show("", "")
      return
    }
    const step = nextInterimStep(unseenWords(live.heard, hypothesis), live.shown, live.shrink)
    if (step.kind === "show") {
      show(step.suffix, hypothesis)
      return
    }
    live.shrink = step.shrink
    live.hypothesis = hypothesis
  }

  const handleResult = (batch: ResultBatch) => {
    if (batch.results.length === 0) return
    guard.heard()
    settle.cancel()
    const { final, hypothesis } = splitResults(batch.results)
    if (!final) {
      handleHypothesis(hypothesis)
      return
    }
    const fresh = unseenWords(live.heard, final)
    if (fresh) absorb(fresh)
    else clearInterim(true)
  }

  const queueRestart = () => {
    restart.cancel()
    if (!live.wanted || !recognition) return
    restart.schedule(() => {
      if (live.wanted) safely(() => recognition.start())
    }, RESTART_MS)
  }

  const beginSession = () => {
    live.heard = ""
    live.hypothesis = ""
    settle.cancel()
    forgetDisplay()
    setView("interim", "")
  }

  if (recognition) {
    Object.assign(recognition, { continuous: false, interimResults: true, lang: defaultLanguage(opts?.lang) })
    recognition.onresult = handleResult
    recognition.onstart = () => {
      restart.cancel()
      beginSession()
      announceInterim("")
      setView("isRecording", true)
    }
    recognition.onerror = (event) => {
      restart.cancel()
      settle.cancel()
      forgetDisplay()
      if (event.error === "no-speech" && live.wanted) {
        setView("interim", "")
        announceInterim("")
        queueRestart()
        return
      }
      endSession("error")
      setView("isRecording", false)
    }
    recognition.onend = () => {
      restart.cancel()
      settle.cancel()
      forgetDisplay()
      setView("isRecording", false)
      if (live.wanted) queueRestart()
    }
  }

  const endSession = (reason: StopReason) => {
    live.wanted = false
    restart.cancel()
    guard.disarm()
    setView({ isListening: false, stopReason: reason })
  }

  const wind = (reason: StopReason) => {
    endSession(reason)
    promoteHypothesis()
    settle.cancel()
    forgetDisplay()
    setView("interim", "")
    announceInterim("")
  }

  const halt = (reason: StopReason) => {
    if (!recognition || !live.wanted) return
    wind(reason)
    safely(() => recognition.stop())
  }

  const start = (limits?: ListeningLimits) => {
    if (!recognition) return
    const inactive = guard.inactiveReason()
    if (inactive) {
      setView("stopReason", inactive)
      return
    }
    restart.cancel()
    live.wanted = true
    setView({ isListening: true, stopReason: undefined })
    guard.arm(limits ?? defaultLimits)
    beginSession()
    safely(() => recognition.start())
  }

  const stop = () => halt("manual")

  onCleanup(() => {
    const wasListening = live.wanted
    guard.dispose()
    wind("cleanup")
    if (recognition && wasListening) safely(() => recognition.stop())
  })

  return {
    isSupported: () => !!Ctor,
    isRecording: () => view.isRecording,
    isListening: () => view.isListening,
    stopReason: () => view.stopReason,
    committed: () => view.committed,
    interim: () => view.interim,
    start,
    stop,
  }
}

export type SpeechRecognitionHandle = ReturnType<typeof createSpeechRecognition>
