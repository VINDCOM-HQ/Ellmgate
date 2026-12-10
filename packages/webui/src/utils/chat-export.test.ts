import { describe, expect, it } from "bun:test"
import { GatewayRequestError, type GatewaySessionDownload } from "@/api/gateway-client"
import { GATEWAY_FAILURE_MESSAGES } from "./gateway-failure"
import { chatDownloadErrorMessage, exportFilename, isChatDownloadRefusal, sessionDownloadFile } from "./chat-export"

const download: GatewaySessionDownload = {
  sessionId: "7d3f1c2a-4b5e-4f60-8a71-9c8d0e1f2a3b",
  title: "Quarterly planning",
  format: "markdown",
  mediaType: "text/markdown",
  exportedAt: "2026-12-09T03:15:00Z",
  messageCount: 1,
  content: "# Quarterly planning\n",
}

describe("exportFilename", () => {
  it("slugifies the title and appends a date + extension", () => {
    const name = exportFilename("Hello, World!", "md")
    expect(name).toMatch(/^hello-world-\d{4}-\d{2}-\d{2}\.md$/)
  })

  it("falls back to 'conversation' for an empty/symbol-only title", () => {
    expect(exportFilename("!!!", "md")).toMatch(/^conversation-\d{4}-\d{2}-\d{2}\.md$/)
  })

  it("truncates very long titles", () => {
    const slug = exportFilename("a".repeat(200), "md").split("-2")[0]
    expect(slug.length).toBeLessThanOrEqual(60)
  })
})

describe("sessionDownloadFile", () => {
  it("saves exactly the Markdown the gateway returned, named after the chat", () => {
    const file = sessionDownloadFile(download)
    expect(file.content).toBe(download.content)
    expect(file.mime).toBe("text/markdown;charset=utf-8")
    expect(file.filename).toMatch(/^quarterly-planning-\d{4}-\d{2}-\d{2}\.md$/)
  })
})

describe("chatDownloadErrorMessage", () => {
  it("explains a policy refusal in the organisation's words", () => {
    const refusal = new GatewayRequestError(
      403,
      GATEWAY_FAILURE_MESSAGES.chat_download_disabled,
      "chat_download_disabled",
    )
    expect(isChatDownloadRefusal(refusal)).toBe(true)
    expect(chatDownloadErrorMessage(refusal)).toBe(GATEWAY_FAILURE_MESSAGES.chat_download_disabled)
  })

  it("says the chat is gone on a 404 and asks to retry when the policy could not be checked", () => {
    expect(chatDownloadErrorMessage(new GatewayRequestError(404, "not found", "not_found"))).toContain(
      "could not be found",
    )
    for (const status of [502, 503]) {
      const error = new GatewayRequestError(status, "service unavailable", "console_unavailable")
      expect(isChatDownloadRefusal(error)).toBe(false)
      expect(chatDownloadErrorMessage(error)).toContain("Try again shortly")
    }
  })

  it("says a chat is too large to download without offering a retry", () => {
    const error = new GatewayRequestError(413, "request too large", "chat_download_too_large")
    expect(isChatDownloadRefusal(error)).toBe(false)
    const message = chatDownloadErrorMessage(error)
    expect(message).toContain("too large to download")
    expect(message).not.toContain("Try again")
  })

  it("passes on the rate limit message when downloads come too fast", () => {
    const error = new GatewayRequestError(429, GATEWAY_FAILURE_MESSAGES.rate_limited, "rate_limited")
    expect(chatDownloadErrorMessage(error)).toBe(GATEWAY_FAILURE_MESSAGES.rate_limited)
  })

  it("falls back to the general message for anything else", () => {
    expect(chatDownloadErrorMessage(new Error("boom"))).toBe("boom")
  })
})
