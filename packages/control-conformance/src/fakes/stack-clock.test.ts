import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { readStackOffsetMs, stackNow } from "./stack-clock"

let scratch: ScratchDir | undefined

beforeEach(() => {
  scratch = createScratchDirSync("conformance-stack-clock")
})

afterEach(() => {
  removeScratchDirSync(scratch)
})

function offsetFile(content: string | null): string {
  if (!scratch) throw new Error("no scratch folder")
  const file = join(scratch.path, "console-offset-ms")
  if (content !== null) writeFileSync(file, content)
  return file
}

describe("stack clock for the fakes", () => {
  it("adds the stack offset the clock driver wrote", () => {
    const now = stackNow(offsetFile("86400000\n"), () => 1_000)
    expect(now()).toBe(86_401_000)
  })

  it("reads the file again on every call, so a clock step reaches a running fake", () => {
    const file = offsetFile("0")
    const now = stackNow(file, () => 1_000)
    expect(now()).toBe(1_000)
    writeFileSync(file, "5000")
    expect(now()).toBe(6_000)
  })

  it("uses no offset without a file, with a missing file or with content that is not whole milliseconds", () => {
    expect(readStackOffsetMs(undefined)).toBe(0)
    expect(readStackOffsetMs("")).toBe(0)
    expect(readStackOffsetMs(offsetFile(null))).toBe(0)
    for (const content of ["-5", "soon", "1.5", "", "1234567890123456"]) {
      expect(readStackOffsetMs(offsetFile(content))).toBe(0)
    }
  })
})
