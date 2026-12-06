import { describe, expect, it } from "bun:test"
import { OPEN_BACKUP_FOLDER, showAgentsMdNotice, type AgentsMdNoticeHost } from "./agents-md-notice"

interface Recorded {
  level: string
  message: string
  items: string[]
}

function host(choice?: string): { host: AgentsMdNoticeHost; shown: Recorded[]; opened: string[] } {
  const shown: Recorded[] = []
  const opened: string[] = []
  const record =
    (level: string) =>
    async (message: string, ...items: string[]) => {
      shown.push({ level, message, items })
      return choice
    }
  return {
    shown,
    opened,
    host: {
      showInformationMessage: record("info"),
      showErrorMessage: record("error"),
      openFolder: async (path: string) => {
        opened.push(path)
      },
    },
  }
}

const base = { worktreePath: "/home/ann/code/shop", templateName: "Engineering" }

describe("showAgentsMdNotice", () => {
  it("stays quiet for routine updates", async () => {
    const fake = host()
    const shown = await showAgentsMdNotice({ ...base, action: "updated" }, fake.host)
    expect(shown).toBe(false)
    expect(fake.shown).toEqual([])
  })

  it("offers to open the backup folder after a replacement", async () => {
    const fake = host(OPEN_BACKUP_FOLDER)
    await showAgentsMdNotice(
      { ...base, action: "replaced", backupPath: "/b/k/x.AGENTS.md", backupDir: "/b/k" },
      fake.host,
    )
    expect(fake.shown[0]?.level).toBe("info")
    expect(fake.shown[0]?.items).toEqual([OPEN_BACKUP_FOLDER])
    expect(fake.opened).toEqual(["/b/k"])
  })

  it("does not open anything when the notice is dismissed", async () => {
    const fake = host(undefined)
    await showAgentsMdNotice(
      { ...base, action: "replaced", backupPath: "/b/k/x.AGENTS.md", backupDir: "/b/k" },
      fake.host,
    )
    expect(fake.opened).toEqual([])
  })

  it("shows failures as errors and stays quiet when the file is created", async () => {
    const fake = host()
    await showAgentsMdNotice({ ...base, action: "failed" }, fake.host)
    const created = await showAgentsMdNotice({ ...base, action: "created" }, fake.host)
    expect(created).toBe(false)
    expect(fake.shown.map((entry) => entry.level)).toEqual(["error"])
    expect(fake.shown.every((entry) => entry.items.length === 0)).toBe(true)
  })
})
