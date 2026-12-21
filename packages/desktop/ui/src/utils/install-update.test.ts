import { describe, expect, test } from "bun:test"
import { installAndRestart } from "./install-update"

describe("installAndRestart", () => {
  test("passes the approved version to the installer before restarting", async () => {
    const calls: string[] = []
    await installAndRestart(
      {
        update: async (version) => {
          calls.push(version)
          return true
        },
        restart: async () => {
          calls.push("restart")
        },
      },
      "2.0.0",
    )
    expect(calls).toEqual(["2.0.0", "restart"])
  })

  test("skips restart when the approved update is no longer staged", async () => {
    let restarted = false
    await installAndRestart(
      {
        update: async () => false,
        restart: async () => {
          restarted = true
        },
      },
      "2.0.0",
    )
    expect(restarted).toBe(false)
  })

  test("reports a failed install attempt without restarting", async () => {
    let restarted = false
    const installed = await installAndRestart(
      {
        update: async () => {
          throw new Error("installer failed")
        },
        restart: async () => {
          restarted = true
        },
      },
      "2.0.0",
    )
    expect(installed).toBe(false)
    expect(restarted).toBe(false)
  })
})
