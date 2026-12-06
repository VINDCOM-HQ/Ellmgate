import { describe, expect, it } from "bun:test"
import { StartupAbortedError, runFatalTask, runIsolatedTasks } from "./startup-task-runner"

describe("runIsolatedTasks", () => {
  it("runs every task in order, logs each failure with the raw error and never throws", async () => {
    const ran: string[] = []
    const logged: { message: string; context: Record<string, unknown> }[] = []
    const failure = new Error("boom")
    await runIsolatedTasks(
      [
        { name: "first", run: async () => void ran.push("first") },
        {
          name: "second",
          run: async () => {
            ran.push("second")
            throw failure
          },
        },
        { name: "third", run: async () => void ran.push("third") },
      ],
      (message, context) => logged.push({ message, context }),
    )
    expect(ran).toEqual(["first", "second", "third"])
    expect(logged).toEqual([{ message: "second failed", context: { error: failure } }])
  })
})

describe("runFatalTask", () => {
  it("logs the raw failure once and rethrows a fixed, cause-free error so nothing raw reaches the runtime printer", async () => {
    const logged: { message: string; context: Record<string, unknown> }[] = []
    const failure = new Error("Failed query: insert into x values ($1)\nparams: admin@example.com")
    const attempt = runFatalTask(
      "auto-migration",
      async () => {
        throw failure
      },
      (message, context) => logged.push({ message, context }),
    )
    const thrown = await attempt.catch((error: unknown) => error)
    expect(thrown).toBeInstanceOf(StartupAbortedError)
    expect(String(thrown)).toBe("StartupAbortedError: auto-migration failed; startup stopped")
    expect((thrown as Error).cause).toBeUndefined()
    expect(JSON.stringify(thrown)).not.toContain("admin@example.com")
    expect(logged).toEqual([{ message: "auto-migration failed; startup stopped", context: { error: failure } }])
  })

  it("resolves when the task succeeds", async () => {
    await expect(
      runFatalTask(
        "noop",
        async () => undefined,
        () => undefined,
      ),
    ).resolves.toBeUndefined()
  })
})
