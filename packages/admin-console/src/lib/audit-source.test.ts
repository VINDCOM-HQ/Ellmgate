import { describe, expect, it } from "bun:test"
import { AUDIT_SOURCES, AUDIT_SOURCE_LABELS, auditSourceOf } from "./audit-source"

describe("auditSourceOf", () => {
  it("names the three sources the audit log can filter by", () => {
    expect(AUDIT_SOURCES).toEqual(["admin", "device", "gateway"])
    expect(AUDIT_SOURCE_LABELS).toEqual({ admin: "Console admin", device: "Device", gateway: "Gateway" })
  })

  it.each([
    [{ action: "gateway.chat.success", resource: "llm_chat" }, "gateway"],
    [{ action: "gateway.session_crypto.key_rotated", resource: "gateway_session_crypto" }, "gateway"],
    [{ action: "redact", resource: "gateway_usage_provisional" }, "gateway"],
    [{ action: "purge", resource: "gateway_session_retention" }, "gateway"],
    [{ action: "agent.tool_call.denied", resource: "agent_pep" }, "device"],
    [{ action: "update", resource: "role" }, "admin"],
    [{ action: "auth_failure", resource: "api_access" }, "admin"],
    [{ action: "read", resource: "audit_trail" }, "admin"],
  ] as const)("classifies %o as %s", (row, source) => {
    expect(auditSourceOf(row)).toBe(source)
  })
})
