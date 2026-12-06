import { Menu, MenuItem, PredefinedMenuItem, Submenu } from "@tauri-apps/api/menu"
import { openUrl } from "@tauri-apps/plugin-opener"
import { type as ostype } from "@tauri-apps/plugin-os"
import { commands } from "../bindings"
import { loadSavedLocale, t } from "../l10n"
import { showManagedUpdatesNotice, SELF_UPDATE_ENABLED } from "./managed-updates"
import { menuLayout, type MenuEntry, type MenuSection } from "./menu-layout"

const nativeItem = (entry: Extract<MenuEntry, { native: unknown }>) =>
  PredefinedMenuItem.new({ item: entry.native === "About" ? { About: null } : entry.native })

const toMenuItem = (entry: MenuEntry) =>
  "native" in entry
    ? nativeItem(entry)
    : MenuItem.new({
        text: entry.label,
        accelerator: entry.shortcut,
        enabled: entry.enabled,
        action: () => void entry.run(),
      })

const toSubmenu = async (section: MenuSection) =>
  Submenu.new({ text: section.title, items: await Promise.all(section.entries.map(toMenuItem)) })

export async function installAppMenu(runAction: (id: string) => void) {
  if (ostype() !== "macos") return
  await loadSavedLocale()
  const sections = menuLayout({
    translate: (key) => t(key),
    command: runAction,
    browse: openUrl,
    checkForUpdates: showManagedUpdatesNotice,
    updatesEnabled: SELF_UPDATE_ENABLED,
    reload: () => window.location.reload(),
    restart: () => commands.relaunchClean().catch(() => undefined),
  })
  const menu = await Menu.new({ items: await Promise.all(sections.map(toSubmenu)) })
  await menu.setAsAppMenu()
}
