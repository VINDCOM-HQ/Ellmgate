import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "bun:test"
import {
  COMPOSER_ADD_MENU_HINT_ITEMS,
  COMPOSER_ADD_MENU_HINT_TITLE,
  COMPOSER_ADD_MENU_LABELS,
} from "./composer-add-menu-items"

const MENU_SOURCE = readFileSync(join(import.meta.dir, "composer-add-menu.tsx"), "utf8")
const APP_SOURCE = readFileSync(join(import.meta.dir, "..", "app.tsx"), "utf8")

const ADMIN_MANAGED_LABELS = [
  "Skills",
  "Manage skills",
  "MCP servers",
  "Plugins",
  "Instructions &amp; lists",
  "Instructions & lists",
  "Your signed-in accounts",
]

const ADMIN_MANAGED_HOOKS = [
  "/skills",
  "/config-lists",
  "openAdminConsolePath",
  "onToggleMcpServer",
  "onAuthoriseMcpServer",
  "onRevokeMcpCredential",
  "onTogglePlugin",
  "onInsertSkill",
]

describe("composer add menu entries", () => {
  it("offers only files and reply style", () => {
    expect(Object.values(COMPOSER_ADD_MENU_LABELS)).toEqual(["Add files or photos", "Use style"])
  })

  it("describes only what the menu offers in the trigger hint", () => {
    expect(COMPOSER_ADD_MENU_HINT_TITLE).toBe("Add to this chat")
    expect([...COMPOSER_ADD_MENU_HINT_ITEMS]).toEqual(["Attach files or photos", "Choose reply style"])
    for (const item of COMPOSER_ADD_MENU_HINT_ITEMS) {
      expect(item).not.toMatch(/skill|mcp|plugin|admin/i)
    }
  })

  it("renders no row for admin-managed skills, MCP servers, plugins or instructions", () => {
    for (const label of ADMIN_MANAGED_LABELS) {
      expect(MENU_SOURCE).not.toContain(`>${label}`)
      expect(MENU_SOURCE).not.toContain(`"${label}"`)
    }
  })

  it("exposes no handler that configures, toggles, signs in to or revokes them", () => {
    for (const hook of ADMIN_MANAGED_HOOKS) {
      expect(MENU_SOURCE).not.toContain(hook)
    }
  })

  it("is mounted without skill, MCP or plugin props", () => {
    const mount = APP_SOURCE.slice(APP_SOURCE.indexOf("<ComposerAddMenu"))
    const props = mount.slice(0, mount.indexOf("/>"))
    expect(props).not.toMatch(/skill|mcp|plugin|openAdminConsolePath/i)
  })

  it("offers no projects: the WebUI is for chat sessions only", () => {
    const sidebar = readFileSync(join(import.meta.dir, "app-sidebar.tsx"), "utf8")
    for (const source of [MENU_SOURCE, APP_SOURCE, sidebar]) {
      expect(source).not.toMatch(/project/i)
    }
  })
})
