import { onCleanup } from "solid-js"

export type AudioAnalysisData = {
  readonly volume: number
  readonly frequencies: Float32Array
  readonly waveform: Float32Array
}

export type AudioAnalyserHandle = {
  readonly isActive: () => boolean
  connect: (stream: MediaStream) => void
  disconnect: () => void
  sample: () => AudioAnalysisData
}

const FFT_SIZE = 256
const SMOOTHING = 0.8
const BIN_COUNT = FFT_SIZE / 2

let sharedContext: AudioContext | undefined

function getOrCreateContext(): AudioContext {
  if (sharedContext && sharedContext.state !== "closed") return sharedContext
  sharedContext = new AudioContext()
  return sharedContext
}

const EMPTY_FREQ = new Float32Array(BIN_COUNT)
const EMPTY_WAVE = new Float32Array(FFT_SIZE)

const EMPTY_DATA: AudioAnalysisData = Object.freeze({
  volume: 0,
  frequencies: EMPTY_FREQ,
  waveform: EMPTY_WAVE,
})

export function createAudioAnalyser(): AudioAnalyserHandle {
  let sourceNode: MediaStreamAudioSourceNode | undefined
  let analyserNode: AnalyserNode | undefined
  let active = false

  const frequencyBuffer = new Float32Array(BIN_COUNT)
  const waveformBuffer = new Float32Array(FFT_SIZE)

  const connect = (stream: MediaStream) => {
    disconnect()
    const ctx = getOrCreateContext()

    if (ctx.state === "suspended") {
      void ctx.resume()
    }

    sourceNode = ctx.createMediaStreamSource(stream)
    analyserNode = ctx.createAnalyser()
    analyserNode.fftSize = FFT_SIZE
    analyserNode.smoothingTimeConstant = SMOOTHING

    sourceNode.connect(analyserNode)
    active = true
  }

  const disconnect = () => {
    if (sourceNode) {
      try {
        sourceNode.disconnect()
      } catch {}
      sourceNode = undefined
    }
    analyserNode = undefined
    active = false
  }

  const sample = (): AudioAnalysisData => {
    if (!analyserNode) return EMPTY_DATA

    analyserNode.getFloatFrequencyData(frequencyBuffer)
    analyserNode.getFloatTimeDomainData(waveformBuffer)

    let sumSquares = 0
    for (let i = 0; i < waveformBuffer.length; i++) {
      const s = waveformBuffer[i]
      sumSquares += s * s
    }
    const rms = Math.sqrt(sumSquares / waveformBuffer.length)

    const volume = Math.min(1, rms / 0.15)

    return {
      volume,
      frequencies: frequencyBuffer,
      waveform: waveformBuffer,
    }
  }

  onCleanup(() => {
    disconnect()
  })

  return {
    isActive: () => active,
    connect,
    disconnect,
    sample,
  }
}
