import { onCleanup } from "solid-js"
import { createStore } from "solid-js/store"

export type TTSOptions = {
  lang?: string
  rate?: number
  pitch?: number
  volume?: number
  voiceURI?: string
  onStart?: () => void
  onEnd?: () => void
  onError?: (err: Error) => void
}

export type TTSHandle = {
  isSupported: () => boolean
  isSpeaking: () => boolean
  speak: (text: string) => void
  stop: () => void
  listVoices: () => SpeechSynthesisVoice[]
}

const getSynth = (): SpeechSynthesis | undefined => {
  if (typeof window === "undefined") return undefined
  if (!("speechSynthesis" in window)) return undefined
  return window.speechSynthesis
}

const getUtteranceCtor = (): (new (text: string) => SpeechSynthesisUtterance) | undefined => {
  if (typeof window === "undefined") return undefined
  const w = window as unknown as {
    SpeechSynthesisUtterance?: new (text: string) => SpeechSynthesisUtterance
  }
  return w.SpeechSynthesisUtterance
}

export function createTTS(opts: TTSOptions = {}): TTSHandle {
  const synth = getSynth()
  const Utterance = getUtteranceCtor()
  const supported = !!synth && !!Utterance

  const [store, setStore] = createStore({
    isSpeaking: false,
    isSupported: supported,
  })

  let currentUtterance: SpeechSynthesisUtterance | undefined

  const resolveVoice = (): SpeechSynthesisVoice | undefined => {
    if (!synth) return undefined
    const voices = synth.getVoices()
    if (opts.voiceURI) {
      const match = voices.find((v) => v.voiceURI === opts.voiceURI)
      if (match) return match
    }
    if (opts.lang) {
      const langMatch = voices.find((v) => v.lang === opts.lang || v.lang.startsWith(`${opts.lang}-`))
      if (langMatch) return langMatch
    }
    return undefined
  }

  const speak = (text: string) => {
    if (!supported || !synth || !Utterance) {
      opts.onError?.(new Error("Speech synthesis is not supported"))
      return
    }
    const trimmed = text.trim()
    if (!trimmed) return
    synth.cancel()
    const utterance = new Utterance(trimmed)
    const voice = resolveVoice()
    if (voice) utterance.voice = voice
    utterance.lang = opts.lang || voice?.lang || (typeof navigator !== "undefined" ? navigator.language : "en-US")
    utterance.rate = opts.rate ?? 1
    utterance.pitch = opts.pitch ?? 1
    utterance.volume = opts.volume ?? 1
    utterance.onstart = () => {
      setStore("isSpeaking", true)
      opts.onStart?.()
    }
    utterance.onend = () => {
      setStore("isSpeaking", false)
      currentUtterance = undefined
      opts.onEnd?.()
    }
    utterance.onerror = (event) => {
      setStore("isSpeaking", false)
      currentUtterance = undefined
      const error = (event as SpeechSynthesisErrorEvent).error
      if (error === "interrupted" || error === "canceled") {
        opts.onEnd?.()
        return
      }
      opts.onError?.(new Error(`Speech synthesis error: ${error}`))
    }
    currentUtterance = utterance
    synth.speak(utterance)
  }

  const stop = () => {
    if (!synth) return
    synth.cancel()
    currentUtterance = undefined
    setStore("isSpeaking", false)
  }

  const listVoices = (): SpeechSynthesisVoice[] => {
    if (!synth) return []
    return synth.getVoices()
  }

  onCleanup(() => {
    stop()
  })

  return {
    isSupported: () => store.isSupported,
    isSpeaking: () => store.isSpeaking,
    speak,
    stop,
    listVoices,
  }
}
