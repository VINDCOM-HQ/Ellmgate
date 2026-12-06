import { describe, expect, it } from "bun:test"
import { analyzed, lines, ruleContext, runRule, testConfig } from "../testing/helpers"
import { binaryKind, fileSize } from "./files"

describe("forbidden-files", () => {
  it("flags secrets, keys, dumps, logs and local databases", () => {
    for (const path of [
      ".env",
      "packages/a/.env.local",
      "certs/server.pem",
      "keys/id_ed25519",
      "x.har",
      "a.log",
      "data.sqlite",
    ]) {
      expect(lines(runRule("forbidden-files", path, "x\n"))).toEqual([0])
    }
  })

  it("allows example env files", () => {
    expect(runRule("forbidden-files", ".env.example", "A=1\n")).toEqual([])
    expect(runRule("forbidden-files", "packages/a/.env.release.example", "A=1\n")).toEqual([])
  })

  it("flags executables and archives by magic bytes", () => {
    expect(binaryKind(new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 2, 1]))).toBe("ELF executable")
    expect(binaryKind(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]))).toBe("zip archive")
    expect(binaryKind(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull()
    expect(
      lines(runRule("forbidden-files", "tools/helper.bin", new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0, 0, 0, 0]))),
    ).toEqual([0])
  })
})

describe("file-size", () => {
  it("applies the text and binary limits", () => {
    const limits = testConfig().files
    const bigText = analyzed("a.txt", "x", { size: limits.maxTextBytes + 1 })
    const bigBinary = analyzed("a.png", new Uint8Array([0x89, 0x00]), { size: limits.maxBinaryBytes + 1 })
    const smallBinary = analyzed("b.png", new Uint8Array([0x89, 0x00]), { size: limits.maxTextBytes + 1 })
    expect(fileSize.check(bigText, ruleContext())).toHaveLength(1)
    expect(fileSize.check(bigBinary, ruleContext())).toHaveLength(1)
    expect(fileSize.check(smallBinary, ruleContext())).toEqual([])
  })
})

describe("file-lines", () => {
  it("flags code files over the line limit", () => {
    const max = testConfig().files.maxLines
    expect(lines(runRule("file-lines", "src/a.ts", "const a = 1\n".repeat(max + 1)))).toEqual([0])
    expect(runRule("file-lines", "src/a.ts", "const a = 1\n".repeat(max))).toEqual([])
    expect(runRule("file-lines", "docs/a.md", "line\n".repeat(max + 10))).toEqual([])
  })
})
