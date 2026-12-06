import { describe, expect, it } from "bun:test"
import {
  debugAppDir,
  DEFAULT_TARGET,
  executable,
  hostTarget,
  isAppleTarget,
  shippedTarget,
  sidecarPath,
} from "../scripts/sidecar/targets"

const SHIPPED = [
  "aarch64-apple-darwin",
  "x86_64-apple-darwin",
  "x86_64-pc-windows-msvc",
  "x86_64-unknown-linux-gnu",
  "aarch64-unknown-linux-gnu",
]

const SUFFIX = process.platform === "win32" ? ".exe" : ""

describe("desktop sidecar targets", () => {
  it("accepts every shipped Rust target", () => {
    for (const target of SHIPPED) expect(shippedTarget(target)).toBe(target)
  })

  it("refuses a target the desktop app does not ship", () => {
    expect(() => shippedTarget("aarch64-pc-windows-msvc")).toThrow("no desktop sidecars")
  })

  it("defaults to a shipped target", () => {
    expect(SHIPPED).toContain(shippedTarget())
    expect(SHIPPED).toContain(hostTarget())
  })

  it("adds the Windows executable suffix once", () => {
    expect(executable("sidecars/ellmgate-engine")).toBe(`sidecars/ellmgate-engine${SUFFIX}`)
    expect(executable("sidecars/ellmgate-engine.exe")).toBe("sidecars/ellmgate-engine.exe")
  })

  it("names sidecars by binary and target under src-tauri", () => {
    expect(sidecarPath("ellmgate-tui", "x86_64-unknown-linux-gnu")).toBe(
      `src-tauri/sidecars/ellmgate-tui-x86_64-unknown-linux-gnu${SUFFIX}`,
    )
  })

  it("treats only Apple targets as macOS builds", () => {
    expect(SHIPPED.filter(isAppleTarget)).toEqual(["aarch64-apple-darwin", "x86_64-apple-darwin"])
  })

  it.if(!Bun.env.RUST_TARGET)("puts debug binaries under the target triple only for cross builds", () => {
    expect(debugAppDir(undefined, DEFAULT_TARGET)).toBe("src-tauri/target/debug")
    const cross = SHIPPED.find((target) => target !== DEFAULT_TARGET) ?? ""
    expect(debugAppDir(undefined, cross)).toBe(`src-tauri/target/${cross}/debug`)
    expect(debugAppDir("/tmp/cargo", cross)).toBe(`/tmp/cargo/${cross}/debug`)
  })
})
