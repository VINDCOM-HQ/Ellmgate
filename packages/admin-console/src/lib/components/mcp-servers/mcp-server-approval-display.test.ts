import { describe, expect, it } from "bun:test"
import { describeMcpServerApproval } from "./mcp-server-approval-display"

describe("a server the gateway will not serve says so in the list", () => {
  it("adds nothing for an approved server, which is every server an admin configures", () => {
    expect(describeMcpServerApproval("approved")).toBeNull()
  })

  it("names the archived terminal state and withdraws the enable toggle, which cannot help", () => {
    const display = describeMcpServerApproval("archived")
    expect(display?.label).toBe("Archived")
    expect(display?.badgeClass).toBe("badge-gray")
    expect(display?.togglable).toBe(false)
  })

  it("names a server no client can reach, and says what clears it", () => {
    const display = describeMcpServerApproval("draft")
    expect(display?.label).toBe("Not approved")
    expect(display?.badgeClass).toBe("badge-amber")
    expect(display?.togglable).toBe(true)
    expect(display?.title).toContain("Save it")
  })

  it("treats a suspended server the same way, because saving it from the console restores it", () => {
    expect(describeMcpServerApproval("suspended")).toEqual(describeMcpServerApproval("draft"))
  })

  it("never leaves an unrecognised state silently invisible", () => {
    const display = describeMcpServerApproval("pending_approval")
    expect(display).not.toBeNull()
    expect(display?.label).toBe("Not approved")
  })

  it("explains every blocked state rather than showing a bare badge", () => {
    for (const state of ["draft", "suspended", "archived", "pending_approval"]) {
      expect(describeMcpServerApproval(state)?.title.length).toBeGreaterThan(20)
    }
  })

  it("uses only semantic badge classes the design guide defines", () => {
    for (const state of ["draft", "suspended", "archived", "pending_approval"]) {
      expect(["badge-gray", "badge-amber"]).toContain(describeMcpServerApproval(state)?.badgeClass ?? "")
    }
  })
})
