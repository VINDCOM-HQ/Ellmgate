import { describe, expect, it } from "bun:test"
import { consoleUserAgent } from "./console-user-agent"

describe("consoleUserAgent", () => {
  it("identifies the console component with the running console version", () => {
    const previous = process.env.ADMIN_CONSOLE_VERSION
    try {
      process.env.ADMIN_CONSOLE_VERSION = "3.1.4"
      expect(consoleUserAgent("Threat-Feed")).toBe("Ellmgate-Threat-Feed/3.1.4")
    } finally {
      if (previous === undefined) delete process.env.ADMIN_CONSOLE_VERSION
      else process.env.ADMIN_CONSOLE_VERSION = previous
    }
  })
})
