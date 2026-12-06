import { describe, it, expect, beforeEach } from "bun:test"
import {
  createStructuredLogger,
  getLogContext,
  redactUrlQuery,
  runWithLogContext,
  type StructuredLogEntry,
} from "./structured-logger"

describe("structured-logger", () => {
  let entries: StructuredLogEntry[]

  beforeEach(() => {
    entries = []
  })

  function testLogger(service = "test-service") {
    return createStructuredLogger({
      service,
      minLevel: "debug",
      sinks: [
        {
          write: (entry) => {
            entries.push(entry)
          },
        },
      ],
    })
  }

  it("emits JSON-shaped entries with service name", () => {
    const logger = testLogger("admin-console")
    logger.info("server started")
    expect(entries).toHaveLength(1)
    expect(entries[0]?.service).toBe("admin-console")
    expect(entries[0]?.level).toBe("info")
    expect(entries[0]?.message).toBe("server started")
    expect(entries[0]?.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })

  it("propagates request context through AsyncLocalStorage", () => {
    const logger = testLogger()
    runWithLogContext({ requestId: "req-123", traceId: "trace-abc" }, () => {
      logger.info("handled request")
    })
    expect(entries[0]?.requestId).toBe("req-123")
    expect(entries[0]?.traceId).toBe("trace-abc")
  })

  it("merges explicit context with active context", () => {
    const logger = testLogger()
    runWithLogContext({ requestId: "req-1" }, () => {
      logger.info("event", { sessionId: "sess-9" })
    })
    expect(entries[0]?.requestId).toBe("req-1")
    expect(entries[0]?.sessionId).toBe("sess-9")
  })

  it("respects minimum log level", () => {
    const logger = createStructuredLogger({
      service: "quiet",
      minLevel: "warn",
      sinks: [
        {
          write: (entry) => {
            entries.push(entry)
          },
        },
      ],
    })
    logger.debug("hidden")
    logger.info("hidden")
    logger.warn("visible")
    expect(entries).toHaveLength(1)
    expect(entries[0]?.level).toBe("warn")
  })

  it("redacts sensitive query string parameters", () => {
    const redacted = redactUrlQuery("/api/auth?token=secret123&page=1")
    expect(redacted).toContain("token=%5Bredacted%5D")
    expect(redacted).toContain("page=1")
  })

  it("exposes active context via getLogContext", () => {
    runWithLogContext({ tenantId: "tenant-1" }, () => {
      expect(getLogContext().tenantId).toBe("tenant-1")
    })
    expect(getLogContext()).toEqual({})
  })
})
