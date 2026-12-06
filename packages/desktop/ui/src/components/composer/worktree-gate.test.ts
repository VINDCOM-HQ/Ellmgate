import { describe, expect, test } from "bun:test"
import { WorkspaceReadiness } from "@/utils/workspace-readiness"
import { cancelQueuedPrompt, isWorktreePending, passWorktreeGate } from "./worktree-gate"

const unique = (label: string) => `/gate-test/${label}-${Math.random().toString(36).slice(2)}`

describe("worktree gate", () => {
  test("passes immediately when the directory is not pending", async () => {
    const directory = unique("ready")
    expect(isWorktreePending(directory)).toBe(false)
    expect(await passWorktreeGate({ directory, sessionId: "s1", timeoutMessage: "late", rollback: () => {} })).toBe(
      true,
    )
  })

  test("waits for the worktree to become ready", async () => {
    const directory = unique("wait")
    WorkspaceReadiness.markPending(directory)
    const gate = passWorktreeGate({ directory, sessionId: "s2", timeoutMessage: "late", rollback: () => {} })
    WorkspaceReadiness.markReady(directory)
    expect(await gate).toBe(true)
  })

  test("throws the failure message when the worktree fails", async () => {
    const directory = unique("fail")
    WorkspaceReadiness.markPending(directory)
    const gate = passWorktreeGate({ directory, sessionId: "s3", timeoutMessage: "late", rollback: () => {} })
    WorkspaceReadiness.markFailed(directory, "disk full")
    await expect(gate).rejects.toThrow("disk full")
  })

  test("cancelling resolves false and runs the rollback once", async () => {
    const directory = unique("cancel")
    WorkspaceReadiness.markPending(directory)
    const calls: string[] = []
    const gate = passWorktreeGate({
      directory,
      sessionId: "s4",
      timeoutMessage: "late",
      rollback: () => calls.push("rb"),
    })
    expect(cancelQueuedPrompt("s4")).toBe(true)
    expect(await gate).toBe(false)
    expect(cancelQueuedPrompt("s4")).toBe(false)
    expect(calls).toEqual(["rb"])
    WorkspaceReadiness.markReady(directory)
  })

  test("times out with the provided message", async () => {
    const directory = unique("slow")
    WorkspaceReadiness.markPending(directory)
    const gate = passWorktreeGate({
      directory,
      sessionId: "s5",
      timeoutMessage: "still preparing",
      rollback: () => {},
      limitMs: 5,
    })
    await expect(gate).rejects.toThrow("still preparing")
    WorkspaceReadiness.markReady(directory)
  })
})
