import { describe, expect, it } from "bun:test"
import { latch } from "./latch"
import { SignInQueue } from "./sign-in-queue"

describe("SignInQueue", () => {
  it("drops a second panel attempt while one is running", async () => {
    const queue = new SignInQueue()
    const release = latch<void>()
    const ran: string[] = []
    const first = queue.exclusive(async () => {
      ran.push("first")
      await release.ready
    })
    await queue.exclusive(async () => {
      ran.push("second")
    })
    release.settle()
    await first
    expect(ran).toEqual(["first"])
  })

  it("runs a sign-in finished elsewhere after the running attempt instead of dropping it", async () => {
    const queue = new SignInQueue()
    const release = latch<void>()
    const ran: string[] = []
    const first = queue.exclusive(async () => {
      ran.push("panel")
      await release.ready
      ran.push("panel done")
    })
    const queued = queue.after(async () => {
      ran.push("elsewhere")
    })
    release.settle()
    await Promise.all([first, queued])
    expect(ran).toEqual(["panel", "panel done", "elsewhere"])
  })

  it("still runs the queued sign-in when the running attempt fails", async () => {
    const queue = new SignInQueue()
    const ran: string[] = []
    const first = queue.exclusive(async () => {
      throw new Error("refused")
    })
    const queued = queue.after(async () => {
      ran.push("elsewhere")
    })
    await expect(first).rejects.toThrow("refused")
    await queued
    expect(ran).toEqual(["elsewhere"])
  })

  it("runs queued sign-ins one at a time in order", async () => {
    const queue = new SignInQueue()
    const ran: string[] = []
    let running = 0
    const step = (name: string) => async () => {
      running += 1
      expect(running).toBe(1)
      await Promise.resolve()
      ran.push(name)
      running -= 1
    }
    await Promise.all([queue.after(step("a")), queue.after(step("b")), queue.after(step("c"))])
    expect(ran).toEqual(["a", "b", "c"])
  })
})
