import { randomUUID } from "node:crypto"
import { rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { TEST_CLOCK_OFFSET_FILE_ENV } from "./clock"
import { TEST_BUILD_GATE_GLOBAL as BUILD_GATE_GLOBAL } from "./test-build-gate"
const OFFSET_FILE_PREFIX = "ellmgate-test-clock-offset-"

export function testClockOffsetPath(): string {
  return join(tmpdir(), `${OFFSET_FILE_PREFIX}${randomUUID()}`)
}

export function openTestClockBuildGate(): void {
  Reflect.set(globalThis, BUILD_GATE_GLOBAL, true)
}

export function closeTestClockBuildGate(): void {
  Reflect.deleteProperty(globalThis, BUILD_GATE_GLOBAL)
}

export type TestClockHarness = {
  readonly setOffset: (offsetMs: number) => void
  readonly restore: () => void
}

export function startTestClock(): TestClockHarness {
  const file = testClockOffsetPath()
  const previous = process.env[TEST_CLOCK_OFFSET_FILE_ENV]
  writeFileSync(file, "0")
  process.env[TEST_CLOCK_OFFSET_FILE_ENV] = file
  openTestClockBuildGate()
  return {
    setOffset: (offsetMs) => writeFileSync(file, String(offsetMs)),
    restore: () => {
      closeTestClockBuildGate()
      if (previous === undefined) delete process.env[TEST_CLOCK_OFFSET_FILE_ENV]
      else process.env[TEST_CLOCK_OFFSET_FILE_ENV] = previous
      rmSync(file, { force: true })
    },
  }
}
