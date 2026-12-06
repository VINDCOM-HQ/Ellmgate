import { afterEach, describe, expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { createSpeechRecognition } from "./speech-recognition"

type Handler<T> = ((event: T) => void) | null

class FakeRecognition {
  static last: FakeRecognition | undefined
  continuous = true
  interimResults = false
  lang = ""
  started = 0
  stopped = 0
  onresult: Handler<{ results: { 0: { transcript: string }; isFinal: boolean }[]; resultIndex: number }> = null
  onerror: Handler<{ error: string }> = null
  onend: (() => void) | null = null
  onstart: (() => void) | null = null

  constructor() {
    FakeRecognition.last = this
  }

  start() {
    this.started += 1
    this.onstart?.()
  }

  stop() {
    this.stopped += 1
  }

  emit(entries: [string, boolean][]) {
    this.onresult?.({
      results: entries.map(([transcript, isFinal]) => ({ 0: { transcript }, isFinal })),
      resultIndex: 0,
    })
  }
}

const host: Record<string, unknown> = globalThis

function withFake<T>(run: () => T) {
  host.SpeechRecognition = FakeRecognition
  return createRoot((dispose) => ({ value: run(), dispose }))
}

afterEach(() => {
  delete host.SpeechRecognition
  FakeRecognition.last = undefined
})

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe("createSpeechRecognition", () => {
  test("reports no support without a recognition constructor", () => {
    createRoot((dispose) => {
      const speech = createSpeechRecognition()
      expect(speech.isSupported()).toBe(false)
      speech.start()
      expect(speech.isRecording()).toBe(false)
      dispose()
    })
  })

  test("configures the recognizer and tracks recording state", () => {
    const { value: speech, dispose } = withFake(() => createSpeechRecognition({ lang: "en-AU" }))
    const fake = FakeRecognition.last as FakeRecognition
    expect(speech.isSupported()).toBe(true)
    expect(fake.lang).toBe("en-AU")
    expect(fake.continuous).toBe(false)
    expect(fake.interimResults).toBe(true)
    speech.start()
    expect(speech.isRecording()).toBe(true)
    fake.onend?.()
    expect(speech.isRecording()).toBe(false)
    dispose()
  })

  test("final results commit only unseen words and notify listeners", () => {
    const finals: string[] = []
    const { value: speech, dispose } = withFake(() => createSpeechRecognition({ onFinal: (text) => finals.push(text) }))
    const fake = FakeRecognition.last as FakeRecognition
    speech.start()
    fake.emit([["open the", true]])
    fake.emit([
      ["open the", true],
      ["file", true],
    ])
    expect(finals).toEqual(["open the", "file"])
    expect(speech.committed()).toBe("open the file")
    dispose()
  })

  test("interim hypotheses show immediately and settle into committed text", async () => {
    const interims: string[] = []
    const { value: speech, dispose } = withFake(() =>
      createSpeechRecognition({ onInterim: (text) => interims.push(text) }),
    )
    const fake = FakeRecognition.last as FakeRecognition
    speech.start()
    fake.emit([["hello", false]])
    expect(speech.interim()).toBe("hello")
    await wait(300)
    expect(speech.committed()).toBe("hello")
    expect(speech.interim()).toBe("")
    expect(interims).toContain("hello")
    dispose()
  })

  test("stop promotes the pending hypothesis", () => {
    const { value: speech, dispose } = withFake(() => createSpeechRecognition())
    const fake = FakeRecognition.last as FakeRecognition
    speech.start()
    fake.emit([["quick note", false]])
    speech.stop()
    expect(speech.committed()).toBe("quick note")
    expect(fake.stopped).toBe(1)
    dispose()
  })

  test("a no-speech error restarts while recording is wanted", async () => {
    const { value: speech, dispose } = withFake(() => createSpeechRecognition())
    const fake = FakeRecognition.last as FakeRecognition
    speech.start()
    fake.onerror?.({ error: "no-speech" })
    await wait(200)
    expect(fake.started).toBe(2)
    fake.onerror?.({ error: "not-allowed" })
    expect(speech.isRecording()).toBe(false)
    dispose()
  })
})
