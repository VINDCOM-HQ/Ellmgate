import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test"
import { credentialUrl } from "@vindcom/platform-core/testing/credential-fixtures"
import { bootLogger, formatBootLogLine } from "./boot-logger"

const EMAIL = "admin@example.test"
const PASSWORD_URL = credentialUrl({
  scheme: "postgres",
  user: "ellmgate",
  password: "Sup3rS3cret",
  host: "db",
  port: 5432,
  path: "/ellmgate",
})

let stdoutSpy: ReturnType<typeof spyOn>
let stderrSpy: ReturnType<typeof spyOn>

beforeEach(() => {
  stdoutSpy = spyOn(process.stdout, "write").mockImplementation(() => true)
  stderrSpy = spyOn(process.stderr, "write").mockImplementation(() => true)
})

afterEach(() => {
  stdoutSpy.mockRestore()
  stderrSpy.mockRestore()
})

describe("formatBootLogLine", () => {
  it("emits one structured JSON line with UTC timestamp, level and service", () => {
    const line = formatBootLogLine("info", "redis connected", { client: "command" }, new Date("2026-10-17T00:00:00Z"))
    expect(JSON.parse(line)).toEqual({
      timestamp: "2026-10-17T00:00:00.000Z",
      level: "info",
      message: "redis connected",
      service: "admin-console",
      client: "command",
    })
  })

  it("serialises database errors safely and scrubs credentials and emails in every string", () => {
    const failure = Object.assign(new Error(`Failed query: insert into "x" values ($1)\nparams: ${EMAIL}`), {
      query: 'insert into "x" values ($1)',
      params: [EMAIL],
      cause: Object.assign(new Error(`bad ${EMAIL}`), { name: "PostgresError", code: "23505" }),
    })
    const line = formatBootLogLine("error", "migration runner failed", {
      error: failure,
      url: PASSWORD_URL,
      nested: { owner: EMAIL },
    })
    expect(line).not.toContain(EMAIL)
    expect(line).not.toContain("Sup3rS3cret")
    expect(line).not.toContain("params")
    expect(JSON.parse(line)).toMatchObject({ errorCode: "23505", errorName: "Error", dbRelation: "x" })
  })

  it("does not let context override the envelope fields", () => {
    const parsed = JSON.parse(formatBootLogLine("warn", "m", { level: "debug", service: "spoof", timestamp: "x" }))
    expect(parsed).toMatchObject({ level: "warn", service: "admin-console" })
    expect(parsed.timestamp).not.toBe("x")
  })

  it("neutralises CR/LF in the message", () => {
    expect(formatBootLogLine("info", "line\r\nforged")).not.toMatch(/forged"[^}]*\n/)
    expect(JSON.parse(formatBootLogLine("info", "line\r\nforged")).message).toBe("line\\x0d\\x0aforged")
  })
})

describe("bootLogger", () => {
  it("writes warn and error to stderr, info to stdout, and never throws", () => {
    bootLogger.info("ready")
    bootLogger.error("failed", { error: new Error("boom") })
    expect(stdoutSpy).toHaveBeenCalledTimes(1)
    expect(stderrSpy).toHaveBeenCalledTimes(1)
    const trap = () => {
      throw new Error("trap")
    }
    const hostile = new Proxy({}, { get: trap, has: trap, ownKeys: trap, getPrototypeOf: trap })
    expect(() => bootLogger.error("hostile", { error: hostile })).not.toThrow()
  })
})
