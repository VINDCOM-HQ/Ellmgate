import { afterEach, describe, expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { createSpeechRecognition } from "./speech-recognition"
import {
  CONTINUOUS_LISTENING,
  DICTATION_LIMITS,
  DICTATION_MAX_DURATION_MS,
  DICTATION_SILENCE_TIMEOUT_MS,
  type PageSignals,
} from "./speech-session-guard"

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

  end() {
    this.onend?.()
  }

  emit(entries: [string, boolean][]) {
    this.onresult?.({
      results: entries.map(([transcript, isFinal]) => ({ 0: { transcript }, isFinal })),
      resultIndex: 0,
    })
  }
}

function createFakePage() {
  const win = new EventTarget()
  const doc = Object.assign(new EventTarget(), { hidden: false })
  const page: PageSignals = { window: win, document: doc }
  const hide = () => {
    doc.hidden = true
    doc.dispatchEvent(new Event("visibilitychange"))
  }
  const blur = () => win.dispatchEvent(new Event("blur"))
  return { page, doc, hide, blur }
}

const host: Record<string, unknown> = globalThis

function mount(options: Parameters<typeof createSpeechRecognition>[0]) {
  host.SpeechRecognition = FakeRecognition
  return createRoot((dispose) => ({ speech: createSpeechRecognition(options), dispose }))
}

afterEach(() => {
  delete host.SpeechRecognition
  FakeRecognition.last = undefined
})

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const fake = () => FakeRecognition.last as FakeRecognition

describe("dictation limits", () => {
  test("defaults stop dictation after ten seconds of silence and two minutes overall", () => {
    expect(DICTATION_SILENCE_TIMEOUT_MS).toBe(10_000)
    expect(DICTATION_MAX_DURATION_MS).toBe(120_000)
    expect(DICTATION_LIMITS).toEqual({ silenceTimeoutMs: 10_000, maxDurationMs: 120_000 })
    expect(CONTINUOUS_LISTENING).toEqual({ silenceTimeoutMs: null, maxDurationMs: null })
  })

  test("stops after the silence timeout and never restarts", async () => {
    const { page } = createFakePage()
    const { speech, dispose } = mount({ page, limits: { silenceTimeoutMs: 60, maxDurationMs: null } })
    speech.start()
    expect(speech.isListening()).toBe(true)
    await wait(100)
    expect(speech.isListening()).toBe(false)
    expect(speech.stopReason()).toBe("silence")
    expect(fake().stopped).toBe(1)
    fake().end()
    await wait(250)
    expect(fake().started).toBe(1)
    expect(speech.isRecording()).toBe(false)
    dispose()
  })

  test("speech results push the silence deadline back", async () => {
    const { page } = createFakePage()
    const { speech, dispose } = mount({ page, limits: { silenceTimeoutMs: 80, maxDurationMs: null } })
    speech.start()
    await wait(50)
    fake().emit([["still talking", true]])
    await wait(50)
    expect(speech.isListening()).toBe(true)
    await wait(60)
    expect(speech.stopReason()).toBe("silence")
    dispose()
  })

  test("stops at the maximum duration even while speech keeps arriving", async () => {
    const { page } = createFakePage()
    const { speech, dispose } = mount({ page, limits: { silenceTimeoutMs: 40, maxDurationMs: 120 } })
    speech.start()
    const chatter = setInterval(() => fake().emit([["television audio", false]]), 15)
    await wait(160)
    clearInterval(chatter)
    expect(speech.isListening()).toBe(false)
    expect(speech.stopReason()).toBe("max-duration")
    dispose()
  })

  test("the maximum duration spans automatic restarts", async () => {
    const { page } = createFakePage()
    const { speech, dispose } = mount({ page, limits: { silenceTimeoutMs: null, maxDurationMs: 300 } })
    speech.start()
    fake().end()
    await wait(200)
    expect(fake().started).toBe(2)
    expect(speech.isListening()).toBe(true)
    await wait(150)
    expect(speech.stopReason()).toBe("max-duration")
    fake().end()
    await wait(200)
    expect(fake().started).toBe(2)
    dispose()
  })

  test("stops immediately when the document becomes hidden", async () => {
    const { page, hide } = createFakePage()
    const { speech, dispose } = mount({ page })
    speech.start()
    hide()
    expect(speech.isListening()).toBe(false)
    expect(speech.stopReason()).toBe("hidden")
    expect(fake().stopped).toBe(1)
    fake().end()
    await wait(200)
    expect(fake().started).toBe(1)
    dispose()
  })

  test("stops immediately when the window loses focus", async () => {
    const { page, blur } = createFakePage()
    const { speech, dispose } = mount({ page })
    speech.start()
    blur()
    expect(speech.isListening()).toBe(false)
    expect(speech.stopReason()).toBe("blur")
    fake().end()
    await wait(200)
    expect(fake().started).toBe(1)
    dispose()
  })

  test("continuous listening still stops on blur and hidden", () => {
    const { page, hide, blur } = createFakePage()
    const { speech, dispose } = mount({ page })
    speech.start(CONTINUOUS_LISTENING)
    blur()
    expect(speech.stopReason()).toBe("blur")
    speech.start(CONTINUOUS_LISTENING)
    expect(speech.isListening()).toBe(true)
    hide()
    expect(speech.stopReason()).toBe("hidden")
    expect(speech.isListening()).toBe(false)
    dispose()
  })

  test("continuous listening ignores silence and duration limits", async () => {
    const { page } = createFakePage()
    const { speech, dispose } = mount({ page, limits: { silenceTimeoutMs: 30, maxDurationMs: 60 } })
    speech.start(CONTINUOUS_LISTENING)
    await wait(100)
    expect(speech.isListening()).toBe(true)
    speech.stop()
    expect(speech.stopReason()).toBe("manual")
    dispose()
  })

  test("refuses to start while the document is hidden", () => {
    const { page, doc } = createFakePage()
    doc.hidden = true
    const { speech, dispose } = mount({ page })
    speech.start()
    expect(fake().started).toBe(0)
    expect(speech.isListening()).toBe(false)
    expect(speech.stopReason()).toBe("hidden")
    dispose()
  })

  test("refuses to start while the window does not have focus", () => {
    const win = new EventTarget()
    const doc = Object.assign(new EventTarget(), { hidden: false, hasFocus: () => false })
    const { speech, dispose } = mount({ page: { window: win, document: doc } })
    speech.start()
    expect(fake().started).toBe(0)
    expect(speech.isListening()).toBe(false)
    expect(speech.stopReason()).toBe("blur")
    dispose()
  })

  test("page events after a manual stop do nothing", () => {
    const { page, blur } = createFakePage()
    const { speech, dispose } = mount({ page })
    speech.start()
    speech.stop()
    blur()
    expect(speech.stopReason()).toBe("manual")
    expect(fake().stopped).toBe(1)
    dispose()
  })

  test("cleanup stops recognition and detaches page listeners", async () => {
    const { page, blur } = createFakePage()
    const { speech, dispose } = mount({ page })
    speech.start()
    dispose()
    expect(fake().stopped).toBe(1)
    blur()
    fake().end()
    await wait(200)
    expect(fake().started).toBe(1)
    expect(fake().stopped).toBe(1)
    expect(speech.isListening()).toBe(false)
  })

  test("an automatic stop keeps the words already heard", () => {
    const finals: string[] = []
    const { page, blur } = createFakePage()
    const { speech, dispose } = mount({ page, onFinal: (text) => finals.push(text) })
    speech.start()
    fake().emit([["half a sentence", false]])
    blur()
    expect(speech.committed()).toBe("half a sentence")
    expect(finals).toEqual(["half a sentence"])
    dispose()
  })

  test("a fatal error ends the session with an error reason", () => {
    const { page } = createFakePage()
    const { speech, dispose } = mount({ page })
    speech.start()
    fake().onerror?.({ error: "not-allowed" })
    expect(speech.isListening()).toBe(false)
    expect(speech.stopReason()).toBe("error")
    dispose()
  })
})
