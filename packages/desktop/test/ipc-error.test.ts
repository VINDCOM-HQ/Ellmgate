import { describe, expect, it } from "bun:test"
import path from "node:path"
import { engineStartFailure, IPC_ERROR_CODES, IpcFailure, invokeChecked, ipcFailure } from "../src/ipc-error"

const RUST_SOURCE = path.join(import.meta.dir, "../src-tauri/src/ipc_error.rs")

function rustCodes(source: string): string[] {
  const body = source.split("pub enum IpcErrorCode {")[1]?.split("}")[0] ?? ""
  return body
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .map((variant) => variant.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase())
}

describe("IpcError", () => {
  it("lists exactly the codes the Rust enum serialises", async () => {
    const source = await Bun.file(RUST_SOURCE).text()
    expect([...IPC_ERROR_CODES].sort()).toEqual(rustCodes(source).sort())
  })

  it("turns a thrown IPC error into a coded failure", () => {
    const failure = ipcFailure({ code: "engine_unavailable", message: "The engine is not running." })
    expect(failure).toBeInstanceOf(IpcFailure)
    expect(failure.code).toBe("engine_unavailable")
    expect(failure.message).toBe("The engine is not running.")
  })

  it("never shows free text that is not a typed IPC error", () => {
    const failure = ipcFailure("Failed to open debug log: C:\\Users\\someone\\secret.log")
    expect(failure.code).toBe("unknown")
    expect(failure.message).not.toContain("secret")
    expect(ipcFailure({ code: "made_up", message: "x" }).code).toBe("unknown")
  })

  it("rethrows command failures as coded errors and passes results through", async () => {
    expect(await invokeChecked(async () => 7)).toBe(7)
    const rejected = await invokeChecked(async () => {
      throw { code: "open_failed", message: "The file could not be opened." }
    }).catch((error: unknown) => error)
    expect(rejected).toBeInstanceOf(IpcFailure)
    expect((rejected as IpcFailure).code).toBe("open_failed")
  })
})

describe("engineStartFailure", () => {
  it("recognises only an engine that did not start, so its own reason can be shown", () => {
    expect(
      engineStartFailure(new IpcFailure("engine_unavailable", "The Ellmgate engine did not start within 120 s.")),
    ).toBe(true)
    expect(engineStartFailure(new IpcFailure("window_unavailable", "The main window is not available."))).toBe(false)
    expect(engineStartFailure("engine_unavailable")).toBe(false)
    expect(engineStartFailure(new Error("engine_unavailable"))).toBe(false)
  })
})
