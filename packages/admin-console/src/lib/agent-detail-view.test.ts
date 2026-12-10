import { describe, expect, it } from "bun:test"
import { agentDetailCallout } from "./agent-detail-view"

describe("agentDetailCallout", () => {
  it("asks for a client update when the client cannot apply the policy", () => {
    const callout = agentDetailCallout({ updateStatus: "update_required", consoleVersion: "1.1.0" })
    expect(callout).toMatchObject({
      tone: "error",
      title: "Update Ellmgate on this device",
      testId: "agent-update-required",
    })
    expect(callout?.body).toContain("will not run")
  })

  it("asks for a console update and names the console version when the client is newer", () => {
    const callout = agentDetailCallout({ updateStatus: "console_update_required", consoleVersion: "1.1.0" })
    expect(callout).toMatchObject({
      tone: "warning",
      title: "Update this console",
      testId: "agent-console-update-required",
    })
    expect(callout?.body).toContain("(1.1.0)")
    expect(callout?.body).toContain("keeps working")
  })

  it("shows no callout when nothing needs doing", () => {
    for (const updateStatus of ["update_available", "up_to_date", "unknown", null] as const) {
      expect(agentDetailCallout({ updateStatus, consoleVersion: "1.1.0" })).toBeNull()
    }
  })
})
