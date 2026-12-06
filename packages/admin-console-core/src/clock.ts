import { readFileSync } from "node:fs"
import { testBuildGateOpenedHere } from "./test-build-gate"

declare const __ELLMGATE_TEST_CLOCK_BUILD__: boolean | undefined

export const TEST_CLOCK_OFFSET_FILE_ENV = "ELLMGATE_TEST_CLOCK_OFFSET_FILE"
export const TEST_CLOCK_MAX_OFFSET_MS = 3_652 * 86_400_000

const EMPTY_TEXT = /^\s*$/
const OFFSET_TEXT = /^\s*(\d+)\s*$/
const LEADING_ZEROS = /^0+(?=\d)/
const SAFE_DIGITS = 15

export type TestClockOffsetReading = {
  readonly offsetMs: number
  readonly problem: string | null
}

export type ClockSource = {
  readonly buildGate: () => boolean
  readonly offsetFile: () => string | undefined
  readonly systemMs: () => number
  readonly warn: (message: string) => void
}

export type Clock = {
  readonly nowMs: () => number
  readonly now: () => Date
}

const NO_OFFSET: TestClockOffsetReading = { offsetMs: 0, problem: null }

function malformed(reason: string): TestClockOffsetReading {
  return { offsetMs: 0, problem: `${TEST_CLOCK_OFFSET_FILE_ENV} ${reason}; using offset 0` }
}

export const TEST_CLOCK_EMPTY_FILE_PROBLEM = `${TEST_CLOCK_OFFSET_FILE_ENV} names an empty file; using offset 0`

const EMPTY_FILE: TestClockOffsetReading = { offsetMs: 0, problem: TEST_CLOCK_EMPTY_FILE_PROBLEM }

export function parseTestClockOffset(text: string): TestClockOffsetReading {
  if (EMPTY_TEXT.test(text)) return EMPTY_FILE
  const match = OFFSET_TEXT.exec(text)
  const digits = match?.[1]?.replace(LEADING_ZEROS, "")
  if (digits === undefined) return malformed("does not hold one non-negative decimal integer")
  const value = digits.length > SAFE_DIGITS ? Number.POSITIVE_INFINITY : Number(digits)
  if (value <= TEST_CLOCK_MAX_OFFSET_MS) return { offsetMs: value, problem: null }
  return {
    offsetMs: TEST_CLOCK_MAX_OFFSET_MS,
    problem: `${TEST_CLOCK_OFFSET_FILE_ENV} offset capped at ${TEST_CLOCK_MAX_OFFSET_MS} ms`,
  }
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT"
}

export function readTestClockOffset(path: string | undefined): TestClockOffsetReading {
  if (path === undefined || path.length === 0) return NO_OFFSET
  try {
    return parseTestClockOffset(readFileSync(path, "utf8"))
  } catch (error) {
    if (isMissingFile(error)) return NO_OFFSET
    return malformed("names a file that cannot be read")
  }
}

function shouldWarn(problem: string, reported: string | null, emptyReported: boolean): boolean {
  if (problem === reported) return false
  return problem !== TEST_CLOCK_EMPTY_FILE_PROBLEM || !emptyReported
}

export function createClock(source: ClockSource): Clock {
  let reported: string | null = null
  let emptyReported = false
  const offsetMs = (): number => {
    if (!source.buildGate()) return 0
    const reading = readTestClockOffset(source.offsetFile())
    const problem = reading.problem
    if (problem !== null && shouldWarn(problem, reported, emptyReported)) source.warn(problem)
    if (reading.problem === TEST_CLOCK_EMPTY_FILE_PROBLEM) emptyReported = true
    reported = reading.problem
    return reading.offsetMs
  }
  const nowMs = (): number => source.systemMs() + offsetMs()
  return { nowMs, now: () => new Date(nowMs()) }
}

function testClockBuildGate(): boolean {
  return (
    typeof __ELLMGATE_TEST_CLOCK_BUILD__ === "boolean" &&
    __ELLMGATE_TEST_CLOCK_BUILD__ === true &&
    testBuildGateOpenedHere()
  )
}

const processClock = createClock({
  buildGate: testClockBuildGate,
  offsetFile: () => process.env[TEST_CLOCK_OFFSET_FILE_ENV],
  systemMs: () => Date.now(),
  warn: (message) => process.emitWarning(message, "EllmgateTestClockWarning"),
})

export function nowMs(): number {
  if (
    typeof __ELLMGATE_TEST_CLOCK_BUILD__ === "boolean" &&
    __ELLMGATE_TEST_CLOCK_BUILD__ === true &&
    testBuildGateOpenedHere()
  ) {
    return processClock.nowMs()
  }
  return Date.now()
}

export function now(): Date {
  return new Date(nowMs())
}
