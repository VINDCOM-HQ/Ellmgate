import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { createSignal } from "solid-js"
import type { GatewayFolder, ShareAccess, UpdateShareRequest } from "@/api/gateway-client"
import type { useGatewayChat } from "@/hooks/use-gateway-chat"

type RowModule = typeof import("./session-row")
type SolidWeb = typeof import("solid-js/web")
type ChatApi = ReturnType<typeof useGatewayChat>

const registeredHere = !GlobalRegistrator.isRegistered
let row: RowModule
let web: SolidWeb

beforeAll(async () => {
  if (registeredHere) GlobalRegistrator.register()
  web = await import("solid-js/web")
  row = await import("./session-row")
})

afterAll(async () => {
  if (registeredHere) await GlobalRegistrator.unregister()
})

const disposers: Array<() => void> = []

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose()
  document.body.innerHTML = ""
})

const SESSION_ID = "0192f7a0-0000-7000-8000-000000000001"
const FOLDER_NAMES = ["Kilo", "Alpha", "Juliet", "Delta", "Lima", "Bravo", "India", "Echo", "Hotel", "Charlie", "Golf"]

function folders(): GatewayFolder[] {
  return FOLDER_NAMES.map((name, index) => ({
    id: `0192f7a0-0000-7000-8000-0000000001${String(index).padStart(2, "0")}`,
    name,
    createdAt: "2026-12-01T00:00:00Z",
  }))
}

type Sharing = {
  shared: boolean
  allowed: boolean
  downloads: boolean
  exported: string[]
  access: ShareAccess
  updates: UpdateShareRequest[]
  unshared: number
}

const BEA = "0192f7a0-0000-7000-8000-0000000002aa"
const ENG = "0192f7a0-0000-7000-8000-0000000002bb"

function sharing(overrides: Partial<Sharing> = {}): Sharing {
  return {
    shared: false,
    allowed: true,
    downloads: true,
    exported: [],
    updates: [],
    unshared: 0,
    access: {
      shareId: "0192f7a0-0000-7000-8000-0000000002cc",
      exportId: "0192f7a0-0000-7000-8000-0000000002dd",
      purpose: "colleague",
      sharedAt: "2026-12-01T00:00:00Z",
      expiresAt: "2099-12-31T00:00:00Z",
      audience: [{ kind: "user", id: BEA, name: "Bea", email: "bea@example.test" }],
    },
    ...overrides,
  }
}

function fakeChat(renamed: string[], share: Sharing = sharing()): ChatApi {
  const partial: Partial<ChatApi> = {
    sessionShared: () => share.shared,
    sharingAllowed: () => share.allowed,
    downloadAllowed: () => share.downloads,
    exportSession: async (sessionId: string) => {
      share.exported.push(sessionId)
    },
    ensureSharePolicy: () => {},
    loadShareAccess: async () => share.access,
    updateShareAccess: async (_id: string, request: UpdateShareRequest) => {
      share.updates.push(request)
      return {
        ...share.access,
        audience: [...share.access.audience, { kind: "role" as const, id: ENG, name: "Engineering", email: null }],
      }
    },
    unshareSession: async () => {
      share.unshared += 1
      return true
    },
    loadShareAudience: async () => ({
      users: [],
      roles: [{ id: ENG, name: "Engineering" }],
      departments: [],
      supportRoles: [],
      policy: {
        enabled: true,
        defaultTtlDays: 30,
        maxTtlDays: 90,
        allowedPurposes: ["colleague"],
        audience: { users: true, roles: true, departments: true, includeSubDepartments: true },
        supportRoleIds: [],
        ownerCanDownload: true,
      },
    }),
    selectedSessionId: () => null,
    setSelectedSessionId: () => {},
    sessionSealedUnavailable: () => false,
    folderIdOf: () => null,
    foldersList: () => folders(),
    sending: () => false,
    deletingSessionId: () => null,
    renameSession: async (_id: string, title: string) => {
      renamed.push(title)
    },
  }
  return partial as ChatApi
}

function mount(share: Sharing = sharing()) {
  const host = document.createElement("div")
  document.body.appendChild(host)
  const renamed: string[] = []
  const chat = fakeChat(renamed, share)
  const [openRowMenuId, setOpenRowMenuId] = createSignal<string | null>(SESSION_ID)
  const [renamingSessionId, setRenamingSessionId] = createSignal<string | null>(null)
  const [renameDraft, setRenameDraft] = createSignal("")
  const [activeFolderFilter, setActiveFolderFilter] = createSignal<string | "ungrouped" | null>(null)
  const dispose = web.render(
    () => (
      <row.SessionRow
        s={{ id: SESSION_ID, title: "Quarterly plan", time: { created: 0, updated: 0 } }}
        chat={chat}
        health={() => ({ state: "ok" })}
        openRowMenuId={openRowMenuId}
        setOpenRowMenuId={setOpenRowMenuId}
        renamingSessionId={renamingSessionId}
        renameDraft={renameDraft}
        setRenameDraft={setRenameDraft}
        startRename={(id, title) => {
          setRenameDraft(title)
          setRenamingSessionId(id)
        }}
        commitRename={() => {
          const title = renameDraft().trim()
          const id = renamingSessionId()
          setRenamingSessionId(null)
          if (id && title) void chat.renameSession(id, title)
        }}
        cancelRename={() => setRenamingSessionId(null)}
        activeFolderFilter={activeFolderFilter}
        setActiveFolderFilter={setActiveFolderFilter}
        folderNameById={() => "Folder"}
        createFolderFor={async () => {}}
        rowMenuItemClass="menu-item"
      />
    ),
    host,
  )
  disposers.push(dispose)
  const menuItems = () =>
    Array.from(host.querySelectorAll('[role="menuitem"]')).map((item) => item.textContent?.trim() ?? "")
  return { host, renamed, menuItems, setOpenRowMenuId }
}

describe("SessionRow chat menu", () => {
  it("offers only the chat actions and folder moves", () => {
    const view = mount()
    const items = view.menuItems()
    expect(items.slice(0, 4)).toEqual(["Rename", "Export", "Share…", "Archive"])
    expect(items).toContain("+ New folder…")
    expect(items.at(-1)).toBe("Delete")
    for (const removed of ["Pin", "Unpin", "Edit tags…", "Unshare"]) {
      expect(items).not.toContain(removed)
    }
  })

  it("lists folders by name inside a scroll area capped at eight rows", () => {
    const view = mount()
    const area = view.host.querySelector('[data-testid="session-folder-options"]') as HTMLElement
    expect(area.style.maxHeight).toBe("16rem")
    expect(area.className).toContain("overflow-y-auto")
    const names = Array.from(area.querySelectorAll('[role="menuitem"]')).map((item) =>
      item.textContent?.replace("📁", "").trim(),
    )
    expect(names).toEqual([...FOLDER_NAMES].sort((a, b) => a.localeCompare(b)))
  })

  it("opens the in-app New folder dialog instead of a browser prompt", () => {
    const view = mount()
    const newFolder = Array.from(view.host.querySelectorAll('[role="menuitem"]')).find(
      (item) => item.textContent?.trim() === "+ New folder…",
    ) as HTMLButtonElement
    newFolder.click()
    expect(document.querySelector('[aria-labelledby="webui-new-folder-title"]')).not.toBeNull()
  })

  it("saves a rename when the field loses focus", () => {
    const view = mount()
    const rename = Array.from(view.host.querySelectorAll('[role="menuitem"]')).find(
      (item) => item.textContent?.trim() === "Rename",
    ) as HTMLButtonElement
    rename.click()
    const input = view.host.querySelector('input[aria-label="Chat title"]') as HTMLInputElement
    input.value = "Q4 plan"
    input.dispatchEvent(new InputEvent("input", { bubbles: true }))
    input.dispatchEvent(new FocusEvent("blur"))
    expect(view.renamed).toEqual(["Q4 plan"])
  })
})

async function settle(): Promise<void> {
  for (let round = 0; round < 5; round += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

function menuItem(host: HTMLElement, label: string): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll('[role="menuitem"]')).find((item) => item.textContent?.trim() === label) as
    | HTMLButtonElement
    | undefined
}

function buttonIn(root: ParentNode, label: string): HTMLButtonElement {
  const found = Array.from(root.querySelectorAll("button")).find((button) => button.textContent?.trim() === label)
  if (!found) throw new Error(`no ${label} button`)
  return found as HTMLButtonElement
}

describe("SessionRow export", () => {
  it("downloads through the chat API when the console policy allows downloads", () => {
    const share = sharing()
    const view = mount(share)
    const exportItem = menuItem(view.host, "Export")
    expect(exportItem).toBeDefined()
    exportItem?.click()
    expect(share.exported).toEqual([SESSION_ID])
  })

  it("hides Export when the console policy forbids downloading chats", () => {
    const view = mount(sharing({ downloads: false }))
    expect(view.menuItems()).not.toContain("Export")
    expect(view.menuItems().slice(0, 3)).toEqual(["Rename", "Share…", "Archive"])
  })
})

describe("SessionRow sharing", () => {
  it("hides Share when the console's policy lets nobody share, and shows no indicator", () => {
    const view = mount(sharing({ allowed: false }))
    expect(view.menuItems()).not.toContain("Share…")
    expect(view.menuItems()).not.toContain("Manage access…")
    expect(view.host.querySelector('[data-testid="session-shared-indicator"]')).toBeNull()
  })

  it("marks a shared chat and keeps Manage access even when sharing has since been turned off", () => {
    const view = mount(sharing({ shared: true, allowed: false }))
    expect(view.host.querySelector('[data-testid="session-shared-indicator"]')).not.toBeNull()
    expect(view.menuItems()).toContain("Manage access…")
    expect(view.menuItems()).not.toContain("Share…")
  })

  it("lists who has access and refuses to remove the last entry", async () => {
    const share = sharing({ shared: true })
    const view = mount(share)
    menuItem(view.host, "Manage access…")?.click()
    await settle()
    const dialog = document.querySelector('[role="dialog"][aria-label="Manage access"]') as HTMLElement
    expect(dialog).not.toBeNull()
    expect(dialog.textContent).toContain("Bea")
    expect(dialog.textContent).toContain("bea@example.test")
    const remove = dialog.querySelector('[aria-label="Remove Bea"]') as HTMLButtonElement
    expect(remove.disabled).toBe(true)
    expect(dialog.textContent).toContain("Use Stop sharing instead")
    const link = dialog.querySelector('input[aria-label="Share link"]') as HTMLInputElement
    expect(link.value).toContain(`/shared/${share.access.shareId}`)
  })

  it("adds a role through the audience search and sends the whole audience", async () => {
    const share = sharing({ shared: true })
    const view = mount(share)
    menuItem(view.host, "Manage access…")?.click()
    await settle()
    await new Promise((resolve) => setTimeout(resolve, 300))
    await settle()
    const dialog = document.querySelector('[role="dialog"]') as HTMLElement
    const option = Array.from(dialog.querySelectorAll('[role="option"]')).find((item) =>
      item.textContent?.includes("Engineering"),
    ) as HTMLButtonElement
    option.click()
    await settle()
    expect(share.updates).toEqual([{ grants: { users: [BEA], roles: [ENG], departments: [] } }])
    expect((dialog.querySelector('[aria-label="Remove Bea"]') as HTMLButtonElement).disabled).toBe(false)
  })

  it("stops sharing only after the owner confirms", async () => {
    const share = sharing({ shared: true })
    const view = mount(share)
    menuItem(view.host, "Manage access…")?.click()
    await settle()
    const dialog = document.querySelector('[role="dialog"]') as HTMLElement
    buttonIn(dialog, "Stop sharing").click()
    expect(share.unshared).toBe(0)
    expect(dialog.textContent).toContain("The link stops working for everyone")
    const confirm = Array.from(dialog.querySelectorAll('[role="group"] button')).find(
      (button) => button.textContent?.trim() === "Stop sharing",
    ) as HTMLButtonElement
    confirm.click()
    await settle()
    expect(share.unshared).toBe(1)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })
})

describe("removed chat organisation stays removed", () => {
  const srcDir = join(import.meta.dir, "..")
  const rowSource = readFileSync(join(import.meta.dir, "session-row.tsx"), "utf8")

  function sources(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) return sources(full)
      return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : []
    })
  }

  it("has no Pin, Edit tags or Unshare label in the chat row", () => {
    for (const label of ["Pin", "Unpin", "Edit tags", "Unshare"]) {
      expect(rowSource).not.toMatch(new RegExp(`\\b${label}\\b`))
    }
  })

  it("has no pin or tag state anywhere in the WebUI source", () => {
    const banned =
      /\b(togglePin|pinnedIds|readPinnedIds|pinnedStorageKey|tagsOf|allTags|setTags|commitTags|activeTagFilter)\b/
    const offenders = sources(srcDir).filter((file) => banned.test(readFileSync(file, "utf8")))
    expect(offenders).toEqual([])
  })

  it("asks for a new folder name without window.prompt", () => {
    expect(rowSource).not.toContain("window.prompt")
    expect(readFileSync(join(srcDir, "hooks", "use-session-list.ts"), "utf8")).not.toContain("window.prompt")
  })
})
