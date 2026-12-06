import { describe, expect, it } from "bun:test"
import { AgentsMdSync } from "./agents-md-sync"

const base = { worktree: "/home/ann/code/shop", templateName: "Engineering" }

const noticeOf = (properties: unknown) => {
  const parsed = AgentsMdSync.Properties.safeParse(properties)
  return parsed.success ? AgentsMdSync.noticeFor(parsed.data) : undefined
}

describe("AgentsMdSync.noticeFor", () => {
  it("stays quiet for routine updates", () => {
    expect(noticeOf({ ...base, action: "updated" })).toBeUndefined()
  })

  it("stays quiet when the file is created", () => {
    expect(noticeOf({ ...base, action: "created" })).toBeUndefined()
  })

  it("always shows a replacement with the backup path and folder", () => {
    const notice = noticeOf({
      ...base,
      action: "replaced",
      backupPath: "/data/agents-md/backups/k/20261005T010203000Z-abcdef12.AGENTS.md",
      backupDir: "/data/agents-md/backups/k",
    })
    expect(notice?.level).toBe("info")
    expect(notice?.message).toContain("20261005T010203000Z-abcdef12.AGENTS.md")
    expect(notice?.backupDir).toBe("/data/agents-md/backups/k")
  })

  it("always shows a failure with its reason", () => {
    const notice = noticeOf({
      ...base,
      action: "failed",
      reason: "unsafe_target",
    })
    expect(notice?.level).toBe("error")
    expect(notice?.message).toContain("symlink")
    expect(notice?.backupDir).toBeUndefined()
  })

  it("shows the client's own text for each failure and refuses free text", () => {
    const backup = noticeOf({ ...base, action: "failed", reason: "backup_failed" })
    expect(backup?.message).toContain("could not be backed up")
    expect(noticeOf({ ...base, action: "failed", reason: "Could not write AGENTS.md: EACCES" })).toBeUndefined()
  })

  it("rejects malformed properties", () => {
    expect(noticeOf({ action: "deleted" })).toBeUndefined()
    expect(noticeOf(null)).toBeUndefined()
  })

  it("handles Windows worktree paths", () => {
    const notice = AgentsMdSync.noticeFor({
      action: "failed",
      worktree: "C:\\Users\\Ann\\code\\shop\\",
      templateName: "Engineering",
    })
    expect(notice?.message).toContain("in shop.")
  })
})
