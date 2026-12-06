import { describe, expect, test } from "bun:test"
import { createLatestRequest } from "./latest-request"

describe("latest request", () => {
  test("an older response cannot replace the selected range even if fetch ignores abort", async () => {
    const requests = createLatestRequest()
    let finishOld!: (value: string) => void
    let oldSignal!: AbortSignal
    const old = requests.run((signal) => {
      oldSignal = signal
      return new Promise<string>((resolve) => {
        finishOld = resolve
      })
    })
    const latest = await requests.run(async () => "new range")
    finishOld("old range")
    expect(latest).toEqual({ status: "success", value: "new range" })
    expect(await old).toEqual({ status: "superseded" })
    expect(oldSignal.aborted).toBe(true)
  })

  test("failure is distinguishable from empty success and cancellation", async () => {
    const requests = createLatestRequest()
    expect(
      (
        await requests.run(async () => {
          throw new Error("unavailable")
        })
      ).status,
    ).toBe("error")
    expect(await requests.run(async () => [])).toEqual({ status: "success", value: [] })
    const pending = requests.run(async () => "unmounted")
    requests.cancel()
    expect(await pending).toEqual({ status: "superseded" })
  })
})
