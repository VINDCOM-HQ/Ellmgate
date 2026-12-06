import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { installFatalHandlers, type FatalLogger, type FatalProcess } from "./boot-fatal"

type Listener = (error: unknown) => void

function fakeProcess(): { proc: FatalProcess; emit: (event: string, error: unknown) => void; exits: number[] } {
  const listeners = new Map<string, Listener[]>()
  const exits: number[] = []
  const proc: FatalProcess = {
    on(event: string, listener: Listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener])
      return proc
    },
    exit(code: number) {
      exits.push(code)
    },
  }
  const emit = (event: string, error: unknown) => {
    for (const listener of listeners.get(event) ?? []) listener(error)
  }
  return { proc, emit, exits }
}

function recordingLogger(): { log: FatalLogger; entries: { message: string; context?: Record<string, unknown> }[] } {
  const entries: { message: string; context?: Record<string, unknown> }[] = []
  return { log: { error: (message, context) => entries.push({ message, context }) }, entries }
}

describe("installFatalHandlers", () => {
  it("logs an uncaught exception through the structured logger and exits with status 1", () => {
    const { proc, emit, exits } = fakeProcess()
    const { log, entries } = recordingLogger()
    installFatalHandlers(proc, log)
    const failure = new Error("Failed query: insert ... params: admin@example.com")
    emit("uncaughtException", failure)
    expect(entries).toEqual([{ message: "fatal: uncaught exception", context: { error: failure } }])
    expect(exits).toEqual([1])
  })

  it("logs an unhandled rejection and exits with status 1", () => {
    const { proc, emit, exits } = fakeProcess()
    const { log, entries } = recordingLogger()
    installFatalHandlers(proc, log)
    emit("unhandledRejection", "boom")
    expect(entries.map((entry) => entry.message)).toEqual(["fatal: unhandled rejection"])
    expect(exits).toEqual([1])
  })

  it("still exits when the logger itself throws", () => {
    const { proc, emit, exits } = fakeProcess()
    installFatalHandlers(proc, {
      error: () => {
        throw new Error("logger broke")
      },
    })
    emit("uncaughtException", new Error("x"))
    expect(exits).toEqual([1])
  })

  it("is the first import of every boot entry point, so it is active before any other module evaluates", () => {
    const root = join(import.meta.dir, "..")
    const firstImport = (file: string) =>
      readFileSync(join(root, file), "utf8")
        .split("\n")
        .find((line) => line.startsWith("import "))
    expect(firstImport("server.js")).toBe('import "./scripts/boot-fatal-handlers.ts"')
    expect(firstImport(join("scripts", "startup.ts"))).toBe('import "./boot-fatal-handlers"')
  })
})
