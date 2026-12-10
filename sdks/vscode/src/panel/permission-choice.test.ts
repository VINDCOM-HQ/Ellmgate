import { describe, it, expect } from "bun:test"
import {
  ALLOW_SESSION_CHOICE,
  APPROVE_CHOICE,
  REJECT_CHOICE,
  approvalChoices,
  approvalMessage,
  offersSession,
  describeTargets,
  diffForApproval,
  mapChoiceToReply,
  toPermissionRequest,
} from "./permission-choice"

describe("mapChoiceToReply", () => {
  it("maps Approve to allow_once", () => {
    expect(mapChoiceToReply(APPROVE_CHOICE)).toBe("allow_once")
  })

  it("maps the session choice to allow_always, which the engine scopes to the session", () => {
    expect(ALLOW_SESSION_CHOICE).toContain("Session")
    expect(mapChoiceToReply(ALLOW_SESSION_CHOICE)).toBe("allow_always")
  })

  it("maps Reject to deny", () => {
    expect(mapChoiceToReply(REJECT_CHOICE)).toBe("deny")
  })

  it("defaults an undefined (dismissed) choice to deny", () => {
    expect(mapChoiceToReply(undefined)).toBe("deny")
  })
})

describe("session approval offer", () => {
  it("is offered only when the engine allows a session approval", () => {
    expect(offersSession({ allowForSession: true })).toBe(true)
    expect(offersSession({ allowForSession: false })).toBe(false)
    expect(offersSession({})).toBe(false)
  })

  it("lists the session choice only when it is offered", () => {
    expect(approvalChoices(true)).toEqual([APPROVE_CHOICE, ALLOW_SESSION_CHOICE, REJECT_CHOICE])
    expect(approvalChoices(false)).toEqual([APPROVE_CHOICE, REJECT_CHOICE])
    expect(ALLOW_SESSION_CHOICE).toBe("Allow for This Session")
  })

  it("says the session choice covers only this exact command, and adds nothing when it is not offered", () => {
    expect(approvalMessage("Ellmgate wants to run git push.", "bash", true)).toBe(
      "Ellmgate wants to run git push. Allow for This Session covers only this exact command.",
    )
    expect(approvalMessage("Ellmgate wants to edit a.ts.", "edit", true)).toBe(
      "Ellmgate wants to edit a.ts. Allow for This Session covers only this exact request.",
    )
    expect(approvalMessage("Ellmgate wants to run git push.", "bash", false)).toBe("Ellmgate wants to run git push.")
  })
})

describe("toPermissionRequest", () => {
  it("returns undefined without an approval carrying a string id", () => {
    expect(toPermissionRequest({})).toBeUndefined()
    expect(toPermissionRequest({ approval: { id: 5 } })).toBeUndefined()
  })

  it("reads the approval of an approval.requested event", () => {
    const request = toPermissionRequest({
      approval: {
        id: "ap_01jcz8k3m5n6p7q8r9s0t00001",
        sessionId: "sn_01jcz8k3m5n6p7q8r9s0t00001",
        permission: "edit",
        patterns: ["src/a.ts"],
        metadata: { mcp: false, severity: "normal", sessionApproval: false },
        alwaysPatterns: [],
        toolCall: { messageId: "mg_01jcz8k3m5n6p7q8r9s0t00001", callId: "tc_1" },
      },
    })
    expect(request).toMatchObject({
      id: "ap_01jcz8k3m5n6p7q8r9s0t00001",
      permission: "edit",
      toolCall: { messageId: "mg_01jcz8k3m5n6p7q8r9s0t00001" },
    })
  })
})

describe("diffForApproval", () => {
  const diffs = [
    { path: "notes.md", status: "modified" },
    { path: "src/a.ts", status: "modified" },
  ]

  it("shows the diff of a path the approval names", () => {
    expect(diffForApproval(diffs, ["src/a.ts"])?.path).toBe("src/a.ts")
    expect(diffForApproval(diffs, ["src\\a.ts"])?.path).toBe("src/a.ts")
  })

  it("shows nothing when the approval names a file with no text diff, such as a Word document", () => {
    expect(diffForApproval(diffs, ["reports/q3.docx"])).toBeUndefined()
    expect(diffForApproval(diffs, [])).toBeUndefined()
  })

  it("describes the files the approval names", () => {
    expect(describeTargets(["report.docx"])).toBe("edit report.docx")
    expect(describeTargets(["a.ts", "b.ts", "c.ts", "d.ts"])).toBe("edit a.ts, b.ts, c.ts and 1 more")
    expect(describeTargets([])).toBe("make an edit")
  })
})
