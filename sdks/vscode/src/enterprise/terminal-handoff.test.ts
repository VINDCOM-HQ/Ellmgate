import { describe, expect, it } from "bun:test"
import { openWithPasswordHandoff, type PasswordHandoff } from "./terminal-handoff"

const TCP = { baseUrl: "http://127.0.0.1:53111", basicAuth: { username: "ellmgate", password: "secret" } }
const SOCKET = { baseUrl: "http://localhost", socketPath: "/run/user/1000/ellmgate-x/engine.sock" }

function recorder() {
  const events: string[] = []
  const handoff: PasswordHandoff = {
    path: "/run/user/1000/ellmgate-tui-x/attach-password",
    dispose: () => events.push("dispose"),
  }
  return {
    events,
    create: async (password: string) => {
      events.push(`create:${password}`)
      return handoff
    },
  }
}

describe("openWithPasswordHandoff", () => {
  it("writes the password file, opens the terminal with its path and cleans up when the terminal closes", async () => {
    const { events, create } = recorder()
    const closers: Array<() => void> = []
    const opened = await openWithPasswordHandoff({
      connection: TCP,
      create,
      open: (passwordFile) => {
        events.push(`open:${passwordFile ?? "none"}`)
        return "terminal"
      },
      whenClosed: (_terminal, cleanup) => closers.push(cleanup),
    })
    expect(opened).toBe("terminal")
    expect(events).toEqual(["create:secret", "open:/run/user/1000/ellmgate-tui-x/attach-password"])
    closers.forEach((close) => close())
    expect(events.at(-1)).toBe("dispose")
  })

  it("deletes the password file and folder when opening the terminal fails", async () => {
    const { events, create } = recorder()
    const attempt = openWithPasswordHandoff({
      connection: TCP,
      create,
      open: () => {
        throw new Error("terminal could not start")
      },
      whenClosed: () => events.push("watch"),
    })
    await expect(attempt).rejects.toThrow(/terminal could not start/)
    expect(events).toEqual(["create:secret", "dispose"])
  })

  it("creates no file for a socket connection", async () => {
    const { events, create } = recorder()
    await openWithPasswordHandoff({
      connection: SOCKET,
      create,
      open: (passwordFile) => {
        events.push(`open:${passwordFile ?? "none"}`)
        return "terminal"
      },
      whenClosed: () => events.push("watch"),
    })
    expect(events).toEqual(["open:none"])
  })
})
