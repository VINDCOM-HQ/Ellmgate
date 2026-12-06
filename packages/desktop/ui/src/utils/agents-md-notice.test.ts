import { describe, expect, it } from "bun:test"
import type { EventFrame } from "@ellmgate-ai/sdk"
import { agentsMdToast } from "./agents-md-notice"

const labels = { openBackupFolderLabel: "Open backup folder", dismissLabel: "Dismiss" }
const base = { worktreePath: "/home/ann/code/shop", templateName: "Engineering" }

type Synced = Extract<EventFrame, { event: "workspace.instructions.synced" }>["data"]

const synced = (data: Synced): EventFrame => ({
  event: "workspace.instructions.synced",
  workspace: base.worktreePath,
  data,
})

describe("agentsMdToast", () => {
  it("returns nothing for routine updates or other events", () => {
    const toast = agentsMdToast(synced({ ...base, action: "updated" }), labels)
    expect(toast).toBeUndefined()
    expect(
      agentsMdToast({ event: "session.turn.finished", workspace: null, data: { sessionId: "sn" } }, labels),
    ).toBeUndefined()
  })

  it("offers to open the backup folder after a replacement", async () => {
    const opened: string[] = []
    const toast = agentsMdToast(
      synced({ ...base, action: "replaced", backupPath: "/b/k/x.AGENTS.md", backupDir: "/b/k" }),
      {
        ...labels,
        openPath: async (path) => {
          opened.push(path)
        },
      },
    )
    expect(toast?.sticky).toBe(true)
    const action = toast?.actions?.[0]
    expect(action?.label).toBe("Open backup folder")
    if (action && typeof action.onClick === "function") action.onClick()
    await Promise.resolve()
    expect(opened).toEqual(["/b/k"])
  })

  it("omits the folder action when the platform cannot open paths", () => {
    const toast = agentsMdToast(
      synced({ ...base, action: "replaced", backupPath: "/b/k/x.AGENTS.md", backupDir: "/b/k" }),
      labels,
    )
    expect(toast?.actions).toBeUndefined()
    expect(toast?.description).toContain("/b/k/x.AGENTS.md")
  })

  it("shows failures persistently and stays quiet when the file is created", () => {
    const failed = agentsMdToast(synced({ ...base, action: "failed" }), labels)
    expect(failed?.tone).toBe("error")
    expect(failed?.sticky).toBe(true)
    const created = agentsMdToast(synced({ ...base, action: "created" }), labels)
    expect(created).toBeUndefined()
  })
})
