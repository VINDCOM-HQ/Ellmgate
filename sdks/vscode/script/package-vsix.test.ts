import { describe, expect, it } from "bun:test"
import path from "node:path"
import { outputPath } from "./package-vsix"

describe("outputPath", () => {
  it("writes ellmgate-<version>.vsix to the extension's out folder by default", () => {
    expect(outputPath([], "0.1.0")).toBe(path.resolve(import.meta.dir, "..", "out", "ellmgate-0.1.0.vsix"))
  })

  it("takes an explicit .vsix path", () => {
    expect(outputPath(["--out", "release/ellmgate-0.1.0.vsix"], "0.1.0")).toBe(
      path.resolve("release/ellmgate-0.1.0.vsix"),
    )
  })

  it("refuses per-target packaging and other options, since the VSIX carries no binaries", () => {
    expect(() => outputPath(["--target", "win32-x64"], "0.1.0")).toThrow("usage")
    expect(() => outputPath(["--out", "ellmgate.zip"], "0.1.0")).toThrow("usage")
    expect(() => outputPath(["--out"], "0.1.0")).toThrow("usage")
  })
})
