import { describe, expect, it } from "bun:test"
import { GATEWAY_READY_GRACE_MS, settleGatewayReadiness } from "./launch"

describe("gateway readiness after start", () => {
  it("waits for /ready to answer 200, so the revocation feed has synced before device checked turns run", async () => {
    const calls: { url: string; timeoutMs: number; accepts200: boolean; accepts503: boolean; pid: number }[] = []
    const ready = await settleGatewayReadiness(
      "http://127.0.0.1:20011",
      { pid: 42, marker: "gw" },
      async (url, timeoutMs, accept, child) => {
        calls.push({
          url,
          timeoutMs,
          accepts200: accept?.(200) ?? false,
          accepts503: accept?.(503) ?? true,
          pid: child?.pid ?? 0,
        })
        return true
      },
    )
    expect(ready).toBe(true)
    expect(calls).toEqual([
      {
        url: "http://127.0.0.1:20011/ready",
        timeoutMs: GATEWAY_READY_GRACE_MS,
        accepts200: true,
        accepts503: false,
        pid: 42,
      },
    ])
  })

  it("lets a gateway that never reports ready go on, for cases that start it with a dependency down", async () => {
    expect(await settleGatewayReadiness("http://127.0.0.1:20011", { pid: 42, marker: "gw" }, async () => false)).toBe(
      false,
    )
  })
})
