import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test"
import { createRoot } from "solid-js"
import { createAudioRecorder } from "./audio-recorder"

let latestRecorder: MockMediaRecorder | null = null

class MockMediaRecorder {
  static isTypeSupported(type: string): boolean {
    return type === "audio/webm;codecs=opus"
  }

  ondataavailable: ((event: BlobEvent) => void) | null = null
  onerror: ((event: Event) => void) | null = null
  onstop: ((event: Event) => void) | null = null
  readonly mimeType: string

  constructor(_stream: MediaStream, options?: MediaRecorderOptions) {
    this.mimeType = options?.mimeType ?? ""
    latestRecorder = this
  }

  start(_timeslice?: number): void {
    return
  }

  stop(): void {
    this.onstop?.(new Event("stop"))
  }
}

const originalMediaRecorder = Object.getOwnPropertyDescriptor(globalThis, "MediaRecorder")
const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator")
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window")

function createMockStream() {
  const stopTrack = mock(() => undefined)
  const stream = {
    getTracks: () => [{ stop: stopTrack } as MediaStreamTrack],
  } as MediaStream
  return { stopTrack, stream }
}

function restoreGlobal(
  name: "MediaRecorder" | "navigator" | "window",
  descriptor: PropertyDescriptor | undefined,
): void {
  if (descriptor) {
    Object.defineProperty(globalThis, name, descriptor)
    return
  }
  Reflect.deleteProperty(globalThis, name)
}

function installBrowserAudioMocks(getUserMedia?: () => Promise<MediaStream>): ReturnType<typeof createMockStream> {
  latestRecorder = null
  const mockStream = createMockStream()
  Object.defineProperty(globalThis, "MediaRecorder", {
    configurable: true,
    value: MockMediaRecorder,
  })
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: mock(getUserMedia ?? (() => Promise.resolve(mockStream.stream))),
      },
    },
  })
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      clearInterval: mock(() => undefined),
      setInterval: mock(() => 1),
    },
  })
  return mockStream
}

describe("createAudioRecorder", () => {
  beforeEach(() => {
    installBrowserAudioMocks()
  })

  afterEach(() => {
    restoreGlobal("MediaRecorder", originalMediaRecorder)
    restoreGlobal("navigator", originalNavigator)
    restoreGlobal("window", originalWindow)
  })

  it("reports cancellation so recordOnce callers can settle pending recordings", async () => {
    let error: Error | null = null

    await createRoot(async (dispose) => {
      try {
        const recorder = createAudioRecorder({
          onError: (err) => {
            error = err
          },
        })

        await recorder.start()
        recorder.cancel()

        expect(error?.message).toBe("Recording cancelled")
      } finally {
        dispose()
      }
    })
  })

  it("reports empty recorder output so pending recordings do not leak", async () => {
    let error: Error | null = null

    await createRoot(async (dispose) => {
      try {
        const recorder = createAudioRecorder({
          onError: (err) => {
            error = err
          },
        })

        await recorder.start()
        recorder.stop()

        expect(error?.message).toBe("No audio captured")
      } finally {
        dispose()
      }
    })
  })

  it("reports cancellation while microphone permission is still pending", async () => {
    let resolveStream: ((stream: MediaStream) => void) | null = null
    const mockStream = installBrowserAudioMocks(
      () =>
        new Promise<MediaStream>((resolve) => {
          resolveStream = resolve
        }),
    )
    let error: Error | null = null

    await createRoot(async (dispose) => {
      try {
        const recorder = createAudioRecorder({
          onError: (err) => {
            error = err
          },
        })

        const startPromise = recorder.start()
        recorder.cancel()
        expect(error?.message).toBe("Recording cancelled")

        resolveStream?.(mockStream.stream)
        await startPromise

        expect(recorder.isRecording()).toBe(false)
        expect(mockStream.stopTrack).toHaveBeenCalledTimes(1)
      } finally {
        dispose()
      }
    })
  })

  it("does not emit a second error if MediaRecorder fires error then stop", async () => {
    let errors: string[] = []

    await createRoot(async (dispose) => {
      try {
        const recorder = createAudioRecorder({
          onError: (err) => {
            errors = [...errors, err.message]
          },
        })

        await recorder.start()
        latestRecorder?.onerror?.(new Event("error"))
        latestRecorder?.onstop?.(new Event("stop"))

        expect(errors).toEqual(["MediaRecorder error"])
      } finally {
        dispose()
      }
    })
  })

  it("ignores late MediaRecorder errors after cancellation", async () => {
    let errors: string[] = []

    await createRoot(async (dispose) => {
      try {
        const recorder = createAudioRecorder({
          onError: (err) => {
            errors = [...errors, err.message]
          },
        })

        await recorder.start()
        recorder.cancel()
        latestRecorder?.onerror?.(new Event("error"))

        expect(errors).toEqual(["Recording cancelled"])
      } finally {
        dispose()
      }
    })
  })
})
