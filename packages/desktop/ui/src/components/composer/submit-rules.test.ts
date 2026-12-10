import { describe, expect, test } from "bun:test"
import {
  isBlankSubmission,
  matchCustomCommand,
  requestErrorMessage,
  sendBlockNotice,
  worktreeChoice,
} from "./submit-rules"

describe("submit rules", () => {
  test("requestErrorMessage prefers server payload, then Error message, then fallback", () => {
    expect(requestErrorMessage({ data: { message: "quota" } }, "fallback")).toBe("quota")
    expect(requestErrorMessage({ data: {} }, "fallback")).toBe("fallback")
    expect(requestErrorMessage(new Error("boom"), "fallback")).toBe("boom")
    expect(requestErrorMessage("weird", "fallback")).toBe("fallback")
  })

  test("isBlankSubmission needs whitespace-only text and nothing attached", () => {
    expect(isBlankSubmission({ text: "  \n", attachments: 0, comments: 0 })).toBe(true)
    expect(isBlankSubmission({ text: "", attachments: 1, comments: 0 })).toBe(false)
    expect(isBlankSubmission({ text: "", attachments: 0, comments: 2 })).toBe(false)
    expect(isBlankSubmission({ text: "hi", attachments: 0, comments: 0 })).toBe(false)
  })

  test("matchCustomCommand matches case-insensitively and keeps raw args", () => {
    const commands = [{ name: "Review" }, { name: "deploy" }]
    expect(matchCustomCommand("/review  src  now", commands)).toEqual({
      command: { name: "Review" },
      typedName: "review",
      args: " src  now",
    })
    expect(matchCustomCommand("/deploy", commands)).toEqual({
      command: { name: "deploy" },
      typedName: "deploy",
      args: "",
    })
    expect(matchCustomCommand("/unknown x", commands)).toBeUndefined()
    expect(matchCustomCommand("review", commands)).toBeUndefined()
  })

  test("worktreeChoice maps the new-session selector value", () => {
    expect(worktreeChoice(undefined)).toEqual({ kind: "project" })
    expect(worktreeChoice("main")).toEqual({ kind: "project" })
    expect(worktreeChoice("create")).toEqual({ kind: "create" })
    expect(worktreeChoice("")).toEqual({ kind: "project" })
    expect(worktreeChoice("/repo/wt")).toEqual({ kind: "existing", directory: "/repo/wt" })
  })

  test("sendBlockNotice picks loading or pending copy", () => {
    expect(sendBlockNotice("config_loading").title).toBe("compose.wait.loading.title")
    expect(sendBlockNotice("config_pending").description).toBe("compose.wait.pending")
    expect(sendBlockNotice("folder_resolving")).toEqual({
      title: "compose.wait.folder.title",
      description: "compose.wait.folder",
    })
  })
})
