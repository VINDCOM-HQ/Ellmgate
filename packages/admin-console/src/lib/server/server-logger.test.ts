import { expect, mock, spyOn, test } from "bun:test"

const databaseEntries: unknown[] = []
const fileLines: string[] = []
mock.module("./application-log-sink", () => ({
  enqueueApplicationLog: (entry: unknown) => {
    databaseEntries.push(entry)
  },
  drainApplicationLogs: async () => true,
}))
mock.module("./rotating-log-file", () => ({
  RotatingLogFile: class {
    async write(lines: string[]) {
      fileLines.push(...lines)
    }
  },
}))
mock.module("./enterprise-loader", () => ({
  enterpriseScannersLoaded: () => false,
  getLoadedEnterpriseScanners: () => {
    throw new Error("Community test")
  },
}))

const { logger, drainTelemetryLogs } = await import("./server-logger")

test("console, local file and database receive the same redacted structured event", async () => {
  const stdout = spyOn(console, "error").mockImplementation(() => {})
  try {
    logger.error("Failure for user@example.invalid", { password: 123456, prompt: "private prompt", prompt_tokens: 12 })
    await drainTelemetryLogs()
    const printed = stdout.mock.calls[0]?.[0]
    expect(typeof printed).toBe("string")
    expect(printed).not.toContain("user@example.invalid")
    expect(printed).not.toContain("123456")
    expect(printed).not.toContain("private prompt")
    expect(JSON.parse(printed as string)).toMatchObject({ prompt_tokens: 12 })
    expect(JSON.stringify(databaseEntries[0])).toBe(printed)
    expect(fileLines[0]).toBe(`${printed}\n`)
  } finally {
    stdout.mockRestore()
  }
})

test("every log level routes error-like context through the safe error serialiser", () => {
  const email = "ops@example.invalid"
  const sealed = "ek2:QmFzZTY0U2VhbGVkVG9rZW5DaXBoZXJ0ZXh0VmFsdWVGb3JUZXN0aW5nT25seQ=="
  const failure = Object.assign(new Error(`Failed query: select 1\nparams: ${email},${sealed}`), {
    params: [email, sealed],
    cause: Object.assign(new Error(`bad value ${email}`), { name: "PostgresError", code: "23505" }),
  })
  const warn = spyOn(console, "warn").mockImplementation(() => {})
  const error = spyOn(console, "error").mockImplementation(() => {})
  try {
    logger.warn("startup task failed", { error: failure.message })
    logger.error("worker failed", { error: failure, stack: failure.stack })
    const lines = [...warn.mock.calls, ...error.mock.calls].map((call) => String(call[0]))
    expect(lines).toHaveLength(2)
    for (const line of lines) {
      expect(line).not.toContain(email)
      expect(line).not.toContain(sealed)
      expect(line).not.toContain("params")
    }
    expect(JSON.parse(lines[1] ?? "{}")).toMatchObject({ errorCode: "23505", errorName: "Error" })
    expect(JSON.parse(lines[1] ?? "{}").stack).toBeUndefined()
  } finally {
    warn.mockRestore()
    error.mockRestore()
  }
})

test("escapes bidi and zero-width characters in the message and plain context strings", () => {
  const info = spyOn(console, "info").mockImplementation(() => {})
  try {
    logger.info("spoof \u202eexe.txt", { label: "a\u200bb" })
    const printed = String(info.mock.calls[0]?.[0])
    expect(printed).not.toMatch(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069]/)
    expect(JSON.parse(printed)).toMatchObject({ message: "spoof \\u202eexe.txt", label: "a\\u200bb" })
  } finally {
    info.mockRestore()
  }
})
