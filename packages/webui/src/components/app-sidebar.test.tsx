import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { SIDEBAR_COLLAPSED_KEY } from "@/app-helpers"
import type { AppSidebarProps } from "./app-sidebar"
import type { SidebarLayoutState } from "@/hooks/use-sidebar-layout"

const register = !GlobalRegistrator.isRegistered
let originalMatchMedia: typeof window.matchMedia
let dispose: (() => void) | undefined
let sidebar: typeof import("./app-sidebar")
let solid: typeof import("solid-js/web")
let layoutModule: typeof import("../hooks/use-sidebar-layout")

beforeAll(async () => {
  if (register) GlobalRegistrator.register()
  originalMatchMedia = window.matchMedia
  sidebar = await import("./app-sidebar")
  solid = await import("solid-js/web")
  layoutModule = await import("../hooks/use-sidebar-layout")
})

afterEach(() => {
  dispose?.()
  document.body.replaceChildren()
  localStorage.removeItem(SIDEBAR_COLLAPSED_KEY)
  window.matchMedia = originalMatchMedia
})

afterAll(async () => {
  if (register) await GlobalRegistrator.unregister()
})

function mount(mobile: boolean) {
  const media = Object.assign(new EventTarget(), { matches: mobile })
  window.matchMedia = (query) =>
    query === "(max-width: 767px)" ? (media as MediaQueryList) : originalMatchMedia.call(window, query)
  localStorage.setItem(SIDEBAR_COLLAPSED_KEY, "true")
  let layout!: SidebarLayoutState
  let newChats = 0
  const chat = {
    createSession: () => {
      newChats++
    },
    sessions: { state: "ready" },
    foldersList: () => [],
  } as unknown as AppSidebarProps["chat"]
  const sessions = {
    sessionListSafe: () => [],
    filteredSessions: () => [],
    visibleFolderIds: () => [],
    sessionQuery: () => "",
    activeFolderFilter: () => null,
    archivedSessions: () => [],
    openRowMenuId: () => null,
    renamingSessionId: () => null,
  } as unknown as AppSidebarProps["sessions"]
  const user = { displayName: "A User", email: "test@example.test" }
  const host = document.createElement("div")
  const trigger = document.createElement("button")
  trigger.id = "webui-mobile-sidebar-trigger"
  trigger.textContent = "Menu"
  document.body.append(trigger, host)
  dispose = solid.render(() => {
    layout = layoutModule.useSidebarLayout({ chat, health: () => ({ state: "ok" }) })
    trigger.addEventListener("click", layout.toggleSidebarCollapsed)
    return (
      <sidebar.AppSidebar
        layout={layout}
        chat={chat}
        sessions={sessions}
        enterprise={{ state: { user } } as AppSidebarProps["enterprise"]}
        health={() => ({ state: "ok" })}
        serverUrl={() => ""}
        sidebarBrand={() => ({ kind: "custom", src: "/test.svg" })}
        sidebarLogoCollapsedSrc={() => "/test.svg"}
        extensionSidebarLinks={() => []}
        navigateToRoute={() => {}}
      />
    )
  }, host)
  return {
    layout,
    trigger,
    newChats: () => newChats,
    resize(next: boolean) {
      media.matches = next
      media.dispatchEvent(new Event("change"))
    },
  }
}

describe("WebUI chat sidebar", () => {
  it("keeps the same toggle focused across desktop states and keeps the compact mark separate", () => {
    mount(false)
    const tab = document.querySelector<HTMLButtonElement>(".webui-sidebar-toggle-tab")!
    tab.focus()
    const initialCollapsed = tab.getAttribute("aria-expanded") === "false"
    if (initialCollapsed) tab.click()
    expect(tab.getAttribute("aria-label")).toBe("Collapse sidebar")
    expect(tab.getAttribute("aria-controls")).toBe("webui-sidebar")
    tab.click()
    expect(document.activeElement).toBe(tab)
    expect(tab.getAttribute("aria-expanded")).toBe("false")
    expect(tab.getAttribute("aria-label")).toBe("Expand sidebar")
    expect(document.querySelector(".webui-sidebar-mark-button")).not.toBeNull()
    expect(document.querySelector(".webui-sidebar-mark-button .webui-sidebar-toggle-chevron")).toBeNull()
    const mark = document.querySelector<HTMLButtonElement>(".webui-sidebar-mark-button")!
    mark.focus()
    mark.click()
    expect(document.activeElement).toBe(tab)
    expect(tab.getAttribute("aria-expanded")).toBe("true")
    expect(document.querySelector(".webui-sidebar-mark-button")).toBeNull()
  })

  it("opens a named mobile drawer, focuses Close, and restores the trigger after Escape or backdrop dismissal", async () => {
    const { trigger, layout } = mount(true)
    expect(layout.mobileSidebarOpen()).toBe(false)
    trigger.click()
    await Promise.resolve()
    const drawer = document.querySelector('[role="dialog"][aria-label="Sidebar"]')
    expect(drawer?.getAttribute("aria-modal")).toBe("true")
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Close sidebar")
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    await Promise.resolve()
    expect(layout.mobileSidebarOpen()).toBe(false)
    expect(document.activeElement).toBe(trigger)
    trigger.click()
    document.querySelector<HTMLElement>(".webui-sidebar-scrim")?.click()
    await Promise.resolve()
    expect(layout.mobileSidebarOpen()).toBe(false)
    expect(document.activeElement).toBe(trigger)
  })

  it("opens new chats from the drawer and preserves the independent desktop rail setting across width changes", () => {
    const { trigger, layout, newChats, resize } = mount(true)
    trigger.click()
    document.querySelector<HTMLButtonElement>(".webui-sidebar-new")?.click()
    expect(newChats()).toBe(1)
    expect(layout.mobileSidebarOpen()).toBe(false)
    expect(localStorage.getItem(SIDEBAR_COLLAPSED_KEY)).toBe("true")
    trigger.click()
    resize(false)
    expect(layout.mobileSidebarOpen()).toBe(false)
    expect(layout.sidebarCollapsed()).toBe(true)
    document.querySelector<HTMLButtonElement>('[data-testid="open-sidebar-button"]')?.click()
    expect(layout.sidebarCollapsed()).toBe(false)
    expect(localStorage.getItem(SIDEBAR_COLLAPSED_KEY)).toBe("false")
    resize(true)
    expect(layout.mobileSidebarOpen()).toBe(false)
  })
})
