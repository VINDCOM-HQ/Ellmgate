import { describe, expect, it } from "bun:test"
import { deferredRegistrationText, resolveMcpServerSaveOutcome } from "./mcp-server-save-outcome"

const DEFERRED_MESSAGE = deferredRegistrationText("unreachable")
const DEFERRED = { status: "deferred", failure: "unreachable" }

function deferredBody(data: Record<string, unknown> = { id: "server-1", oauthClientId: "client-1" }) {
  return { data: { ...data, oauthRegistration: DEFERRED } }
}

describe("resolveMcpServerSaveOutcome", () => {
  it("closes the form on an ordinary create", () => {
    const outcome = resolveMcpServerSaveOutcome({ data: { id: "server-1" } }, { editingId: null })
    expect(outcome.toast).toEqual({ message: "MCP server created.", type: "success" })
    expect(outcome.keepFormOpen).toBe(false)
    expect(outcome.deferredRegistrationMessage).toBeNull()
    expect(outcome.editingId).toBeNull()
    expect(outcome.linkedOauthClientId).toBeNull()
  })

  it("closes the form on an ordinary update, and says so", () => {
    const outcome = resolveMcpServerSaveOutcome({ data: { id: "server-1" } }, { editingId: "server-1" })
    expect(outcome.toast).toEqual({ message: "MCP server updated.", type: "success" })
    expect(outcome.keepFormOpen).toBe(false)
  })

  it("survives a response body that could not be read", () => {
    const outcome = resolveMcpServerSaveOutcome(null, { editingId: null })
    expect(outcome.toast).toEqual({ message: "MCP server created.", type: "success" })
    expect(outcome.keepFormOpen).toBe(false)
  })

  it("keeps the form open so the deferred registration warning is read, not glimpsed", () => {
    const outcome = resolveMcpServerSaveOutcome(deferredBody(), { editingId: null })
    expect(outcome.keepFormOpen).toBe(true)
    expect(outcome.deferredRegistrationMessage).toBe(DEFERRED_MESSAGE)
    expect(outcome.toast.type).toBe("warning")
  })

  it("carries the saved server id forward so a second save updates rather than duplicates", () => {
    const outcome = resolveMcpServerSaveOutcome(deferredBody(), { editingId: null })
    expect(outcome.editingId).toBe("server-1")
  })

  it("keeps the id being edited when the response omits one", () => {
    const outcome = resolveMcpServerSaveOutcome(deferredBody({ oauthClientId: "client-1" }), {
      editingId: "server-9",
    })
    expect(outcome.editingId).toBe("server-9")
    expect(outcome.keepFormOpen).toBe(true)
  })

  it("closes the form rather than risk a duplicate create when no id came back", () => {
    const outcome = resolveMcpServerSaveOutcome(deferredBody({}), { editingId: null })
    expect(outcome.keepFormOpen).toBe(false)
    expect(outcome.editingId).toBeNull()
    expect(outcome.toast).toEqual({ message: DEFERRED_MESSAGE, type: "warning" })
    expect(outcome.deferredRegistrationMessage).toBeNull()
  })

  it("reports the OAuth application the save linked, so its state can be shown", () => {
    const outcome = resolveMcpServerSaveOutcome(deferredBody(), { editingId: null })
    expect(outcome.linkedOauthClientId).toBe("client-1")
  })

  it("treats a completed or unneeded registration as an ordinary save", () => {
    for (const oauthRegistration of [
      { status: "registered", failure: null },
      { status: "not_required", failure: null },
    ]) {
      const outcome = resolveMcpServerSaveOutcome({ data: { id: "server-1", oauthRegistration } }, { editingId: null })
      expect(outcome.keepFormOpen).toBe(false)
      expect(outcome.deferredRegistrationMessage).toBeNull()
      expect(outcome.toast.type).toBe("success")
    }
  })

  it("shows its own fixed text for each closed failure code", () => {
    const texts = new Set<string>()
    for (const failure of ["blocked_target", "refused", "unreachable", "unreadable"] as const) {
      const outcome = resolveMcpServerSaveOutcome(
        { data: { id: "server-1", oauthRegistration: { status: "deferred", failure } } },
        { editingId: null },
      )
      expect(outcome.deferredRegistrationMessage).toBe(deferredRegistrationText(failure))
      texts.add(outcome.deferredRegistrationMessage ?? "")
    }
    expect(texts.size).toBe(4)
  })

  it("ignores an unknown failure code or server-sent text", () => {
    const outcome = resolveMcpServerSaveOutcome(
      {
        data: { id: "server-1", oauthRegistration: { status: "deferred", failure: "custom", message: "server text" } },
      },
      { editingId: null },
    )
    expect(outcome.keepFormOpen).toBe(false)
    expect(outcome.deferredRegistrationMessage).toBeNull()
    expect(outcome.toast.type).toBe("success")
  })

  it("ignores fields of the wrong type rather than passing them on", () => {
    const outcome = resolveMcpServerSaveOutcome(
      { data: { id: 7, oauthClientId: false, oauthRegistration: { status: 9, failure: 9 } } },
      { editingId: null },
    )
    expect(outcome.keepFormOpen).toBe(false)
    expect(outcome.linkedOauthClientId).toBeNull()
    expect(outcome.editingId).toBeNull()
  })
})
