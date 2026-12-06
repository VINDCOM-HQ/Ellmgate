import { describe, expect, it } from "bun:test"
import {
  isAdminConsoleChatSessionId,
  isConsoleAssistantUsageSource,
  isUuidSessionId,
  TOKEN_USAGE_SOURCES,
} from "./token-usage-source"

describe("token-usage-source", () => {
  it("identifies console assistant usage source", () => {
    expect(isConsoleAssistantUsageSource(TOKEN_USAGE_SOURCES.CONSOLE_ASSISTANT)).toBe(true)
    expect(isConsoleAssistantUsageSource("webui")).toBe(false)
    expect(isConsoleAssistantUsageSource(null)).toBe(false)
  })

  it("detects uuid session ids", () => {
    expect(isUuidSessionId("550e8400-e29b-41d4-a716-446655440000")).toBe(true)
    expect(isUuidSessionId("ses_abc123")).toBe(false)
  })

  it("detects admin console chat sessions from usage source", () => {
    expect(
      isAdminConsoleChatSessionId("550e8400-e29b-41d4-a716-446655440000", TOKEN_USAGE_SOURCES.CONSOLE_ASSISTANT),
    ).toBe(true)
    expect(isAdminConsoleChatSessionId("ses_gateway", TOKEN_USAGE_SOURCES.WEBUI)).toBe(false)
  })
})
