import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdirSync, rmdirSync, rmSync, writeFileSync } from "node:fs"
import {
  createClock,
  nowMs,
  now,
  parseTestClockOffset,
  readTestClockOffset,
  TEST_CLOCK_MAX_OFFSET_MS,
  TEST_CLOCK_OFFSET_FILE_ENV,
} from "./clock"
import { closeTestClockBuildGate, openTestClockBuildGate, testClockOffsetPath } from "./clock.test-support"

const HOUR_MS = 60 * 60 * 1000
const SYSTEM_MS = Date.UTC(2026, 10, 28, 9, 0, 0)

let offsetFile = ""

beforeEach(() => {
  offsetFile = testClockOffsetPath()
})

afterEach(() => {
  closeTestClockBuildGate()
  delete process.env[TEST_CLOCK_OFFSET_FILE_ENV]
  if (offsetFile.length > 0) rmSync(offsetFile, { force: true })
})

function fixedClock(options: { gate: boolean; file?: string }) {
  const warnings: string[] = []
  const clock = createClock({
    buildGate: () => options.gate,
    offsetFile: () => options.file,
    systemMs: () => SYSTEM_MS,
    warn: (message) => {
      warnings.push(message)
    },
  })
  return { clock, warnings }
}

describe("parseTestClockOffset", () => {
  it("reads a plain decimal integer of milliseconds", () => {
    expect(parseTestClockOffset("3600000")).toEqual({ offsetMs: 3_600_000, problem: null })
  })

  it("allows surrounding whitespace and a trailing newline", () => {
    expect(parseTestClockOffset("  42\r\n")).toEqual({ offsetMs: 42, problem: null })
  })

  it("accepts zero", () => {
    expect(parseTestClockOffset("0")).toEqual({ offsetMs: 0, problem: null })
  })

  for (const empty of ["", "   ", "\n", " \r\n "]) {
    it(`treats ${JSON.stringify(empty)} as an empty file: offset 0 with an empty-file problem`, () => {
      expect(parseTestClockOffset(empty)).toEqual({
        offsetMs: 0,
        problem: `${TEST_CLOCK_OFFSET_FILE_ENV} names an empty file; using offset 0`,
      })
    })
  }

  for (const malformed of ["-5", "1.5", "1e6", "abc", "12 34", "+7", "0x10"]) {
    it(`treats ${JSON.stringify(malformed)} as malformed with offset 0`, () => {
      const reading = parseTestClockOffset(malformed)
      expect(reading.offsetMs).toBe(0)
      expect(reading.problem).not.toBeNull()
    })
  }

  it("keeps a value at the ten year cap", () => {
    expect(parseTestClockOffset(String(TEST_CLOCK_MAX_OFFSET_MS))).toEqual({
      offsetMs: TEST_CLOCK_MAX_OFFSET_MS,
      problem: null,
    })
  })

  it("caps a value past ten years and reports it", () => {
    const reading = parseTestClockOffset(String(TEST_CLOCK_MAX_OFFSET_MS + 1))
    expect(reading.offsetMs).toBe(TEST_CLOCK_MAX_OFFSET_MS)
    expect(reading.problem).toContain("capped")
  })

  it("caps a value far beyond the safe integer range", () => {
    const reading = parseTestClockOffset("9".repeat(40))
    expect(reading.offsetMs).toBe(TEST_CLOCK_MAX_OFFSET_MS)
    expect(reading.problem).toContain("capped")
  })

  it("sets the cap at 3,652 days, the same cap as the engine", () => {
    expect(TEST_CLOCK_MAX_OFFSET_MS).toBe(3_652 * 24 * HOUR_MS)
  })
})

describe("readTestClockOffset", () => {
  it("returns offset 0 without a problem when no file is named", () => {
    expect(readTestClockOffset(undefined)).toEqual({ offsetMs: 0, problem: null })
    expect(readTestClockOffset("")).toEqual({ offsetMs: 0, problem: null })
  })

  it("returns offset 0 without a problem when the file is missing", () => {
    expect(readTestClockOffset(testClockOffsetPath())).toEqual({ offsetMs: 0, problem: null })
  })

  it("reads the offset from the named file", () => {
    writeFileSync(offsetFile, "7200000\n")
    expect(readTestClockOffset(offsetFile)).toEqual({ offsetMs: 7_200_000, problem: null })
  })

  it("reports a malformed file as offset 0 with a problem", () => {
    writeFileSync(offsetFile, "-1")
    const reading = readTestClockOffset(offsetFile)
    expect(reading.offsetMs).toBe(0)
    expect(reading.problem).not.toBeNull()
  })

  it("reports an unreadable path as offset 0 with a problem", () => {
    const directory = testClockOffsetPath()
    mkdirSync(directory)
    try {
      const reading = readTestClockOffset(directory)
      expect(reading.offsetMs).toBe(0)
      expect(reading.problem).not.toBeNull()
    } finally {
      rmdirSync(directory)
    }
  })
})

describe("createClock", () => {
  it("adds the offset when the build gate is open", () => {
    writeFileSync(offsetFile, String(HOUR_MS))
    const { clock } = fixedClock({ gate: true, file: offsetFile })
    expect(clock.nowMs()).toBe(SYSTEM_MS + HOUR_MS)
    expect(clock.now().getTime()).toBe(SYSTEM_MS + HOUR_MS)
  })

  it("ignores the offset file when the build gate is closed", () => {
    writeFileSync(offsetFile, String(HOUR_MS))
    const { clock, warnings } = fixedClock({ gate: false, file: offsetFile })
    expect(clock.nowMs()).toBe(SYSTEM_MS)
    expect(clock.now().getTime()).toBe(SYSTEM_MS)
    expect(warnings).toEqual([])
  })

  it("does not read the file at all when the build gate is closed", () => {
    let consulted = false
    const clock = createClock({
      buildGate: () => false,
      offsetFile: () => {
        consulted = true
        return offsetFile
      },
      systemMs: () => SYSTEM_MS,
      warn: () => undefined,
    })
    clock.nowMs()
    expect(consulted).toBe(false)
  })

  it("uses the system clock when no file is named", () => {
    const { clock } = fixedClock({ gate: true })
    expect(clock.nowMs()).toBe(SYSTEM_MS)
  })

  it("rereads the file on every call so time can move while the process runs", () => {
    writeFileSync(offsetFile, "0")
    const { clock } = fixedClock({ gate: true, file: offsetFile })
    expect(clock.nowMs()).toBe(SYSTEM_MS)
    writeFileSync(offsetFile, String(2 * HOUR_MS))
    expect(clock.nowMs()).toBe(SYSTEM_MS + 2 * HOUR_MS)
    rmSync(offsetFile)
    expect(clock.nowMs()).toBe(SYSTEM_MS)
  })

  it("warns once when the file turns malformed and falls back to offset 0", () => {
    writeFileSync(offsetFile, "soon")
    const { clock, warnings } = fixedClock({ gate: true, file: offsetFile })
    expect(clock.nowMs()).toBe(SYSTEM_MS)
    expect(clock.nowMs()).toBe(SYSTEM_MS)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain(TEST_CLOCK_OFFSET_FILE_ENV)
    writeFileSync(offsetFile, "-3")
    expect(clock.nowMs()).toBe(SYSTEM_MS)
    expect(warnings).toHaveLength(1)
    writeFileSync(offsetFile, "5")
    expect(clock.nowMs()).toBe(SYSTEM_MS + 5)
    writeFileSync(offsetFile, "-3")
    expect(clock.nowMs()).toBe(SYSTEM_MS)
    expect(warnings).toHaveLength(2)
  })

  it("treats an empty file as offset 0 and warns about it only once for the life of the clock", () => {
    writeFileSync(offsetFile, "")
    const { clock, warnings } = fixedClock({ gate: true, file: offsetFile })
    expect(clock.nowMs()).toBe(SYSTEM_MS)
    expect(clock.nowMs()).toBe(SYSTEM_MS)
    writeFileSync(offsetFile, "5")
    expect(clock.nowMs()).toBe(SYSTEM_MS + 5)
    writeFileSync(offsetFile, "  \n")
    expect(clock.nowMs()).toBe(SYSTEM_MS)
    expect(warnings).toEqual([`${TEST_CLOCK_OFFSET_FILE_ENV} names an empty file; using offset 0`])
  })

  it("warns when an absurd offset is capped", () => {
    writeFileSync(offsetFile, "9".repeat(20))
    const { clock, warnings } = fixedClock({ gate: true, file: offsetFile })
    expect(clock.nowMs()).toBe(SYSTEM_MS + TEST_CLOCK_MAX_OFFSET_MS)
    expect(warnings).toHaveLength(1)
  })
})

describe("process clock", () => {
  it("is inert under bun test while the build gate is closed, even with the variable and file set", () => {
    writeFileSync(offsetFile, String(1000 * HOUR_MS))
    process.env[TEST_CLOCK_OFFSET_FILE_ENV] = offsetFile
    const before = Date.now()
    const value = nowMs()
    const after = Date.now()
    expect(value).toBeGreaterThanOrEqual(before)
    expect(value).toBeLessThanOrEqual(after)
    expect(now().getTime()).toBeLessThanOrEqual(Date.now())
  })

  it("applies the offset once a test opens the build gate", () => {
    writeFileSync(offsetFile, String(1000 * HOUR_MS))
    process.env[TEST_CLOCK_OFFSET_FILE_ENV] = offsetFile
    openTestClockBuildGate()
    const before = Date.now()
    const value = nowMs()
    expect(value).toBeGreaterThanOrEqual(before + 1000 * HOUR_MS)
    expect(value).toBeLessThanOrEqual(Date.now() + 1000 * HOUR_MS)
  })

  it("stays inert when a polluted Object.prototype carries the build gate", () => {
    writeFileSync(offsetFile, String(1000 * HOUR_MS))
    process.env[TEST_CLOCK_OFFSET_FILE_ENV] = offsetFile
    const prototype = Object.prototype as Record<string, unknown>
    prototype.__ELLMGATE_TEST_CLOCK_BUILD__ = true
    try {
      const before = Date.now()
      const value = nowMs()
      expect(value).toBeGreaterThanOrEqual(before)
      expect(value).toBeLessThanOrEqual(Date.now())
    } finally {
      Reflect.deleteProperty(prototype, "__ELLMGATE_TEST_CLOCK_BUILD__")
    }
  })

  it("stays inert when the build gate global holds anything but the boolean true", () => {
    writeFileSync(offsetFile, String(1000 * HOUR_MS))
    process.env[TEST_CLOCK_OFFSET_FILE_ENV] = offsetFile
    for (const value of ["true", 1]) {
      Reflect.set(globalThis, "__ELLMGATE_TEST_CLOCK_BUILD__", value)
      expect(nowMs()).toBeLessThanOrEqual(Date.now())
    }
  })

  it("closes again when the gate is closed", () => {
    writeFileSync(offsetFile, String(1000 * HOUR_MS))
    process.env[TEST_CLOCK_OFFSET_FILE_ENV] = offsetFile
    openTestClockBuildGate()
    closeTestClockBuildGate()
    expect(nowMs()).toBeLessThanOrEqual(Date.now())
  })
})
