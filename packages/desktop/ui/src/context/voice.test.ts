import { describe, expect, it } from "bun:test"
import { createAnalyserMicStreamController } from "./voice"

class FakeTrack {
  private stopped = false

  stop() {
    this.stopped = true
  }

  isStopped() {
    return this.stopped
  }
}

class FakeStream {
  constructor(private readonly tracks: readonly FakeTrack[]) {}

  getTracks() {
    return this.tracks
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve
    reject = promiseReject
  })
  return { promise, resolve, reject }
}

describe("createAnalyserMicStreamController", () => {
  it("shares a pending stream request between concurrent callers", async () => {
    const pendingStream = deferred<FakeStream>()
    let requestCount = 0
    const controller = createAnalyserMicStreamController({
      getRecorderStream: () => undefined,
      getUserMedia: () => {
        requestCount++
        return pendingStream.promise
      },
    })

    const firstRequest = controller.requestMicStream()
    const secondRequest = controller.requestMicStream()
    const stream = new FakeStream([new FakeTrack()])
    pendingStream.resolve(stream)

    expect(await firstRequest).toBe(stream)
    expect(await secondRequest).toBe(stream)
    expect(requestCount).toBe(1)
  })

  it("retries after getUserMedia rejects", async () => {
    const failedStream = deferred<FakeStream>()
    const recoveredStream = new FakeStream([new FakeTrack()])
    const mediaRequests = [failedStream.promise, Promise.resolve(recoveredStream)]
    const controller = createAnalyserMicStreamController({
      getRecorderStream: () => undefined,
      getUserMedia: () => {
        const request = mediaRequests.shift()
        if (!request) return Promise.reject(new Error("unexpected getUserMedia call"))
        return request
      },
    })

    const firstRequest = controller.requestMicStream()
    failedStream.reject(new Error("permission denied"))
    const firstResult = await firstRequest.catch((error: unknown) => error)
    const secondResult = await controller.requestMicStream()

    expect(firstResult).toBeInstanceOf(Error)
    expect(secondResult).toBe(recoveredStream)
  })

  it("stops an acquired analyser stream on release", async () => {
    const track = new FakeTrack()
    const stream = new FakeStream([track])
    const controller = createAnalyserMicStreamController({
      getRecorderStream: () => undefined,
      getUserMedia: () => Promise.resolve(stream),
    })

    const acquired = await controller.requestMicStream()
    controller.releaseMicStream()

    expect(acquired).toBe(stream)
    expect(track.isStopped()).toBe(true)
  })

  it("stops a stream that arrives after release", async () => {
    const pendingStream = deferred<FakeStream>()
    const controller = createAnalyserMicStreamController({
      getRecorderStream: () => undefined,
      getUserMedia: () => pendingStream.promise,
    })

    const streamRequest = controller.requestMicStream()
    controller.releaseMicStream()

    const track = new FakeTrack()
    pendingStream.resolve(new FakeStream([track]))

    const result = await streamRequest.catch((error: unknown) => error)

    expect(result).toBeInstanceOf(Error)
    if (!(result instanceof Error)) throw new Error("expected stream request to reject")
    expect(result.message).toBe("Microphone stream request was cancelled")
    expect(track.isStopped()).toBe(true)
  })

  it("does not let a stale request clear a newer pending request", async () => {
    const firstPendingStream = deferred<FakeStream>()
    const secondPendingStream = deferred<FakeStream>()
    const mediaRequests = [firstPendingStream, secondPendingStream]
    const controller = createAnalyserMicStreamController({
      getRecorderStream: () => undefined,
      getUserMedia: () => {
        const pending = mediaRequests.shift()
        if (!pending) return Promise.reject(new Error("unexpected getUserMedia call"))
        return pending.promise
      },
    })

    const firstRequest = controller.requestMicStream()
    controller.releaseMicStream()
    const secondRequest = controller.requestMicStream()

    const firstTrack = new FakeTrack()
    firstPendingStream.resolve(new FakeStream([firstTrack]))
    const firstResult = await firstRequest.catch((error: unknown) => error)

    const secondTrack = new FakeTrack()
    const secondStream = new FakeStream([secondTrack])
    secondPendingStream.resolve(secondStream)
    const secondResult = await secondRequest

    expect(firstResult).toBeInstanceOf(Error)
    expect(firstTrack.isStopped()).toBe(true)
    expect(secondResult).toBe(secondStream)
    expect(secondTrack.isStopped()).toBe(false)
  })

  it("does not stop recorder-owned streams on release", async () => {
    const recorderTrack = new FakeTrack()
    const recorderStream = new FakeStream([recorderTrack])
    const controller = createAnalyserMicStreamController({
      getRecorderStream: () => recorderStream,
      getUserMedia: () => Promise.reject(new Error("getUserMedia should not be called")),
    })

    const stream = await controller.requestMicStream()
    controller.releaseMicStream()

    expect(stream).toBe(recorderStream)
    expect(recorderTrack.isStopped()).toBe(false)
  })
})
