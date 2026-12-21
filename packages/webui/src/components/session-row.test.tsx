import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { createSignal } from "solid-js"
import { Show } from "solid-js"
import { useSessionList, type SessionListState } from "@/hooks/use-session-list"
import type { GatewayFolder, ShareAccess, UpdateShareRequest } from "@/api/gateway-client"
import type { useGatewayChat } from "@/hooks/use-gateway-chat"

type RowModule = typeof import("./session-row")
type SolidWeb = typeof import("solid-js/web")
type ChatApi = ReturnType<typeof useGatewayChat>

const registeredHere = !GlobalRegistrator.isRegistered
let SessionFolderGroup: typeof import("./session-folder-group").SessionFolderGroup
let NewFolderDialog: typeof import("./new-folder-dialog").NewFolderDialog
let ShareDialog: typeof import("./share-dialog").ShareDialog
let row: RowModule
let web: SolidWeb

beforeAll(async () => {
  if (registeredHere) GlobalRegistrator.register()
  web = await import("solid-js/web")
  row = await import("./session-row")
  ShareDialog = (await import("./share-dialog")).ShareDialog
  NewFolderDialog = (await import("./new-folder-dialog")).NewFolderDialog
  SessionFolderGroup = (await import("./session-folder-group")).SessionFolderGroup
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

function mount(share: Sharing = sharing(), overrides: Partial<ChatApi> = {}) {
  const host = document.createElement("div")
  document.body.appendChild(host)
  const renamed: string[] = []
  const session = { id: SESSION_ID, title: "Quarterly plan", time: { created: 0, updated: 0 } }
  const chat = Object.assign(
    fakeChat(renamed, share),
    {
      sessions: Object.assign(() => [session], { state: "ready", latest: [session] }),
      archivedIds: () => new Set<string>(),
    },
    overrides,
  )
  let state!: SessionListState
  const dispose = web.render(() => {
    state = useSessionList({ chat, models: { selection: () => null } })
    state.setOpenRowMenuId(SESSION_ID)
    const [moving, setMoving] = createSignal(false)
    const [sharingMode, setSharingMode] = createSignal<"new" | "manage">()
    return (
      <>
        <row.SessionRow
          s={session}
          chat={chat}
          health={() => ({ state: "ok" })}
          {...state}
          onMoveToFolder={() => setMoving(true)}
          onShare={() => setSharingMode(chat.sessionShared(session.id) ? "manage" : "new")}
        />
        <Show when={moving()}>
          <NewFolderDialog
            move={{
              current: chat.folderIdOf(session.id),
              folders: chat.foldersList,
              create: chat.createFolder,
              apply: (id) => chat.setSessionFolder(session.id, id),
            }}
            onClose={() => setMoving(false)}
          />
        </Show>
        <Show when={sharingMode()}>
          <ShareDialog
            sessionTitle={session.title}
            origin={window.location.origin}
            shared={sharingMode() === "manage"}
            onClose={() => setSharingMode(undefined)}
            loadAudience={chat.loadShareAudience}
            share={(request) => chat.shareSession(session.id, request)}
            loadAccess={() => chat.loadShareAccess(session.id)}
            updateAccess={(request) => chat.updateShareAccess(session.id, request)}
            unshare={() => chat.unshareSession(session.id)}
          />
        </Show>
      </>
    )
  }, host)
  disposers.push(dispose)
  const menuItems = () =>
    Array.from(document.querySelectorAll('[role="menuitem"]')).map((item) => item.textContent?.trim() ?? "")
  return { host, renamed, menuItems, state, setOpenRowMenuId: state.setOpenRowMenuId }
}

describe("SessionRow chat menu", () => {
  it("offers only the chat actions and folder moves", () => {
    const view = mount()
    const items = view.menuItems()
    expect(items.slice(0, 4)).toEqual(["Rename", "Export", "Share…", "Archive"])
    expect(items).toContain("Move to folder")
    expect(items.at(-1)).toBe("Delete")
    for (const removed of ["Pin", "Unpin", "Edit tags…", "Unshare"]) {
      expect(items).not.toContain(removed)
    }
  })

  it("offers sorted folder destinations in a separate named dialog", () => {
    mount()
    menuItem("Move to folder")!.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
    const options = document.querySelector<HTMLSelectElement>('select[id="webui-folder-destination"], dialog select')!
    expect(Array.from(options.options).map((option) => option.value)).toEqual([
      "",
      ...folders()
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((folder) => folder.id),
      "new",
    ])
  })

  it("groups by saved membership, retains chat order within folders, and excludes archived chats", () => {
    const sessions = ["one", "two", "three", "four"].map((id) => ({ id, title: id, time: { created: 0, updated: 0 } }))
    const [first, second] = folders()
    const view = mount(sharing(), {
      sessions: Object.assign(() => sessions, { state: "ready", latest: sessions }) as ChatApi["sessions"],
      archivedIds: () => new Set(["four"]),
      folderIdOf: (id) => (id === "one" || id === "three" ? first!.id : id === "two" ? second!.id : null),
    })
    expect(view.state.visibleFolderIds()).toEqual(
      folders()
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((folder) => folder.id),
    )
    expect(
      view.state
        .groupedSessions()
        .get(first!.id)
        ?.map((s) => s.id),
    ).toEqual(["one", "three"])
    view.state.setActiveFolderFilter(second!.id)
    expect(view.state.filteredSessions()?.map((s) => s.id)).toEqual(["two"])
    view.state.setSessionQuery("three")
    expect(view.state.visibleFolderIds()).toEqual([])
    view.state.setActiveFolderFilter(null)
    expect(view.state.visibleFolderIds()).toEqual([first!.id])
  })

  it("expands collapsed folder contents on search and keeps ungrouped chats visible without folders", async () => {
    const host = document.createElement("div")
    document.body.appendChild(host)
    const [filter, setFilter] = createSignal("")
    const [name, setName] = createSignal<string | undefined>("Work")
    disposers.push(
      web.render(
        () => (
          <SessionFolderGroup name={name()} filter={filter()}>
            <span>Quarterly plan</span>
          </SessionFolderGroup>
        ),
        host,
      ),
    )
    const section = host.querySelector("details")!
    expect(section.open).toBe(true)
    expect(section.querySelector("summary")?.textContent).toBe("Work")
    section.open = false
    setFilter("Quarterly")
    await settle()
    expect(section.open).toBe(true)
    setName(undefined)
    expect(host.querySelector("details")).toBeNull()
    expect(host.textContent).toBe("Quarterly plan")
  })

  it("creates a folder for the selected chat, moves it to an existing folder, then unfiles it", async () => {
    const [folder, setFolder] = createSignal<string | null>(null)
    const created: string[] = []
    const existing = folders()[0]!
    const view = mount(sharing(), {
      createFolder: async (name) => {
        created.push(name)
        return ENG
      },
      setSessionFolder: async (id, dest) => {
        expect(id).toBe(SESSION_ID)
        setFolder(dest)
        return true
      },
      folderIdOf: folder,
    })
    function choose(value: string) {
      const select = document.querySelector<HTMLSelectElement>("dialog select")!
      select.value = value
      select.dispatchEvent(new Event("change", { bubbles: true }))
    }
    function submit() {
      document.querySelector("dialog form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
    }
    menuItem("Move to folder")!.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
    choose("new")
    const input = document.querySelector<HTMLInputElement>('[name="folder-name"]')!
    input.value = "  Work  "
    input.dispatchEvent(new InputEvent("input", { bubbles: true }))
    submit()
    await settle()
    expect(created).toEqual(["Work"])
    expect(folder()).toBe(ENG)
    view.setOpenRowMenuId(SESSION_ID)
    menuItem("Move to folder")!.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
    choose(existing.id)
    submit()
    await settle()
    expect(folder()).toBe(existing.id)
    view.setOpenRowMenuId(SESSION_ID)
    menuItem("Move to folder")!.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
    choose("")
    submit()
    await settle()
    expect(folder()).toBeNull()
  })

  it("archives the chosen chat and only deletes after confirmation", async () => {
    const archived: string[] = []
    const deleted: string[] = []
    const view = mount(sharing(), {
      archiveSession: async (id, value) => {
        if (value) archived.push(id)
      },
      deleteSession: async (id) => {
        deleted.push(id)
      },
    })
    menuItem("Archive")!.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
    expect(archived).toEqual([SESSION_ID])
    const original = window.confirm
    try {
      window.confirm = () => false
      view.setOpenRowMenuId(SESSION_ID)
      menuItem("Delete")!.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
      expect(deleted).toEqual([])
      window.confirm = () => true
      view.setOpenRowMenuId(SESSION_ID)
      menuItem("Delete")!.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
      expect(deleted).toEqual([SESSION_ID])
    } finally {
      window.confirm = original
    }
  })

  it("saves a rename when the field loses focus", () => {
    const view = mount()
    const rename = Array.from(document.querySelectorAll('[role="menuitem"]')).find(
      (item) => item.textContent?.trim() === "Rename",
    ) as HTMLButtonElement
    rename.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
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

function menuItem(label: string): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll('[role="menuitem"]')).find(
    (item) => item.textContent?.trim() === label,
  ) as HTMLButtonElement | undefined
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
    const exportItem = menuItem("Export")
    expect(exportItem).toBeDefined()
    exportItem?.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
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
    menuItem("Manage access…")?.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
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
    menuItem("Manage access…")?.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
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

  it("creates a colleague link only after an audience has been selected", async () => {
    const share = sharing()
    const submitted: unknown[] = []
    const view = mount(share, {
      shareSession: async (id, request) => {
        submitted.push([id, request.grants])
        return share.access
      },
    })
    menuItem("Share…")!.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
    await settle()
    await new Promise((resolve) => setTimeout(resolve, 300))
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    const create = buttonIn(dialog, "Create link")
    expect(create.disabled).toBe(true)
    dialog.querySelector<HTMLButtonElement>('[role="option"]')!.click()
    create.click()
    await settle()
    expect(submitted).toEqual([[SESSION_ID, { users: [], roles: [ENG], departments: [] }]])
    expect(dialog.querySelector<HTMLInputElement>('[aria-label="Share link"]')?.value).toContain(share.access.shareId)
  })

  it("stops sharing only after the owner confirms", async () => {
    const share = sharing({ shared: true })
    const view = mount(share)
    menuItem("Manage access…")?.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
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
