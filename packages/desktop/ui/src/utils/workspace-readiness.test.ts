import { describe, expect, test } from "bun:test"
import { WorkspaceReadiness } from "./workspace-readiness"

const dir = (name: string) => `/tmp/ellmgate-worktree-${name}-${crypto.randomUUID()}`

describe("WorkspaceReadiness", () => {
  test("normalizes trailing slashes", () => {
    const key = dir("normalize")
    WorkspaceReadiness.markReady(`${key}/`)

    expect(WorkspaceReadiness.lookup(key)).toEqual({ status: "ready" })
  })

  test("pending does not overwrite a terminal state", () => {
    const key = dir("pending")
    WorkspaceReadiness.markFailed(key, "boom")
    WorkspaceReadiness.markPending(key)

    expect(WorkspaceReadiness.lookup(key)).toEqual({ status: "failed", message: "boom" })
  })

  test("wait resolves shared pending waiter when ready", async () => {
    const key = dir("wait-ready")
    WorkspaceReadiness.markPending(key)

    const a = WorkspaceReadiness.whenSettled(key)
    const b = WorkspaceReadiness.whenSettled(`${key}/`)

    expect(a).toBe(b)

    WorkspaceReadiness.markReady(key)

    expect(await a).toEqual({ status: "ready" })
    expect(await b).toEqual({ status: "ready" })
  })

  test("wait resolves with failure message", async () => {
    const key = dir("wait-failed")
    const waiting = WorkspaceReadiness.whenSettled(key)

    WorkspaceReadiness.markFailed(key, "permission denied")

    expect(await waiting).toEqual({ status: "failed", message: "permission denied" })
    expect(await WorkspaceReadiness.whenSettled(key)).toEqual({ status: "failed", message: "permission denied" })
  })
})
