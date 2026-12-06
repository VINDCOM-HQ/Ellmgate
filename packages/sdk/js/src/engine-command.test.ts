import { describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { resolveEngineCommand, taskkillPath } from "./engine-command.js"

describe("resolveEngineCommand", () => {
  const binaryName = process.platform === "win32" ? "ellmgate-engine.exe" : "ellmgate-engine"
  const withBinary = (run: (dir: string) => void) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "ellmgate-sdk-path-"))
    try {
      writeFileSync(path.join(dir, binaryName), "")
      run(dir)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  it("prefers an explicit absolute command", () => {
    const program = path.resolve("/opt/engine")
    expect(resolveEngineCommand([program, "--flag"], { ELLMGATE_SERVE_COMMAND: "other" })).toEqual([program, "--flag"])
  })

  it("accepts ELLMGATE_SERVE_COMMAND as a JSON array so paths may contain spaces", () => {
    const program = path.resolve("/Program Files/Ellmgate/ellmgate-engine")
    expect(resolveEngineCommand(undefined, { ELLMGATE_SERVE_COMMAND: JSON.stringify([program, "--x"]) })).toEqual([
      program,
      "--x",
    ])
  })

  it("accepts a whitespace separated ELLMGATE_SERVE_COMMAND like the TUI sidecar", () => {
    const program = path.resolve("/opt/ellmgate-engine")
    expect(resolveEngineCommand(undefined, { ELLMGATE_SERVE_COMMAND: `  ${program}   --x ` })).toEqual([program, "--x"])
  })

  it("resolves the default binary to an absolute path from absolute PATH entries", () => {
    withBinary((dir) => {
      const env = { PATH: ["relative-dir", "", dir].join(path.delimiter) }
      expect(resolveEngineCommand(undefined, env)).toEqual([path.join(dir, binaryName)])
    })
  })

  it("never resolves the binary from the working directory or a relative PATH entry", () => {
    withBinary((dir) => {
      const previous = process.cwd()
      process.chdir(dir)
      try {
        expect(() => resolveEngineCommand(undefined, { PATH: [".", "sub"].join(path.delimiter) })).toThrow(
          /could not find ellmgate-engine on PATH/,
        )
      } finally {
        process.chdir(previous)
      }
    })
  })

  it("rejects a relative command path", () => {
    expect(() => resolveEngineCommand(["./ellmgate-engine"], {})).toThrow(/absolute path/)
    expect(() => resolveEngineCommand(undefined, { ELLMGATE_SERVE_COMMAND: "bin/ellmgate-engine" })).toThrow(
      /absolute path/,
    )
  })

  it("rejects a malformed JSON command", () => {
    expect(() => resolveEngineCommand(undefined, { ELLMGATE_SERVE_COMMAND: '["unterminated' })).toThrow(
      /ELLMGATE_SERVE_COMMAND/,
    )
    expect(() => resolveEngineCommand(undefined, { ELLMGATE_SERVE_COMMAND: "[1, 2]" })).toThrow(
      /ELLMGATE_SERVE_COMMAND/,
    )
  })
})

describe("taskkillPath", () => {
  it("uses an absolute SystemRoot", () => {
    expect(taskkillPath({ SystemRoot: "D:/Win" })).toBe(path.win32.join("D:/Win", "System32", "taskkill.exe"))
    expect(taskkillPath({ SystemRoot: "E:\\Windows" })).toBe(path.win32.join("E:/Windows", "System32", "taskkill.exe"))
  })

  it("falls back to the default Windows directory when SystemRoot is missing or relative", () => {
    const fallback = path.win32.join("C:/Windows", "System32", "taskkill.exe")
    expect(taskkillPath({})).toBe(fallback)
    expect(taskkillPath({ SystemRoot: "Windows" })).toBe(fallback)
    expect(taskkillPath({ SystemRoot: "./evil" })).toBe(fallback)
    expect(taskkillPath({ SystemRoot: "/Windows" })).toBe(fallback)
  })
})
