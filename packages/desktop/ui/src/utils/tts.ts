import { onCleanup } from "solid-js"
import { createStore } from "solid-js/store"

type TTSOptions = {
  lang?: string
  rate?: number
  pitch?: number
  volume?: number
  voiceURI?: string
  onStart?: () => void
  onEnd?: () => void
  onError?: (err: Error) => void
}

const getSynth = (): SpeechSynthesis | undefined => {
  if (typeof window === "undefined") return undefined
  if (!("speechSynthesis" in window)) return undefined
  return window.speechSynthesis
}

const getUtteranceCtor = (): (new (text: string) => SpeechSynthesisUtterance) | undefined => {
  if (typeof window === "undefined") return undefined
  const w = window as unknown as { SpeechSynthesisUtterance?: new (text: string) => SpeechSynthesisUtterance }
  return w.SpeechSynthesisUtterance
}

export function createTTS(opts: TTSOptions = {}) {
  const synth = getSynth()
  const Utterance = getUtteranceCtor()
  const supported = !!synth && !!Utterance

  if (synth) synth.getVoices()

  const [store, setStore] = createStore({
    isSpeaking: false,
    isSupported: supported,
  })

  let currentUtterance: SpeechSynthesisUtterance | undefined

  let activeVoiceURI = opts.voiceURI ?? ""
  let activeRate = opts.rate ?? 1

  const isNeuralVoice = (v: SpeechSynthesisVoice): boolean => /online|natural/i.test(v.name)

  const resolveVoice = (): SpeechSynthesisVoice | undefined => {
    if (!synth) return undefined
    const voices = synth.getVoices()
    if (!voices.length) return undefined

    if (activeVoiceURI) {
      const match = voices.find((voice) => voice.voiceURI === activeVoiceURI)
      if (match) return match
    }
    const userLang = opts.lang || (typeof navigator !== "undefined" ? navigator.language : "en")
    const langPrefix = userLang.split("-")[0]

    const exactLang = voices.filter((v) => v.lang === userLang)
    const familyLang = voices.filter((v) => v.lang.startsWith(langPrefix + "-"))
    const langVoices = exactLang.length > 0 ? exactLang : familyLang

    const neural = langVoices.find(isNeuralVoice)
    if (neural) return neural

    if (exactLang.length > 0) {
      const familyNeural = familyLang.find(isNeuralVoice)
      if (familyNeural) return familyNeural
    }

    if (langVoices.length > 0) return langVoices[0]

    return undefined
  }

  const speakWithVoice = (trimmed: string) => {
    if (!synth || !Utterance) return
    synth.cancel()
    const utterance = new Utterance(trimmed)
    const voice = resolveVoice()
    if (voice) utterance.voice = voice
    utterance.lang = opts.lang || voice?.lang || (typeof navigator !== "undefined" ? navigator.language : "en-US")
    utterance.rate = activeRate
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

  const speak = (text: string) => {
    if (!supported || !synth || !Utterance) {
      opts.onError?.(new Error("Speech synthesis is not supported"))
      return
    }
    const trimmed = text.trim()
    if (!trimmed) return

    const voices = synth.getVoices()
    if (voices.length === 0 && typeof speechSynthesis !== "undefined") {
      const onReady = () => {
        speechSynthesis.removeEventListener("voiceschanged", onReady)
        clearTimeout(timeout)
        speakWithVoice(trimmed)
      }
      const timeout = setTimeout(() => {
        speechSynthesis.removeEventListener("voiceschanged", onReady)
        speakWithVoice(trimmed)
      }, 500)
      speechSynthesis.addEventListener("voiceschanged", onReady)
      return
    }

    speakWithVoice(trimmed)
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

  const setVoiceURI = (uri: string) => {
    activeVoiceURI = uri
  }

  const setRate = (rate: number) => {
    activeRate = Math.max(0.1, Math.min(10, rate))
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
    setVoiceURI,
    setRate,
  }
}

export type TTSHandle = ReturnType<typeof createTTS>
