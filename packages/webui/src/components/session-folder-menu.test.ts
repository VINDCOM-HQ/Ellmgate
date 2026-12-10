import { describe, expect, it } from "bun:test"
import type { GatewayFolder } from "@/api/gateway-client"
import {
  FOLDER_MENU_ROW_REM,
  FOLDER_MENU_VISIBLE_ROWS,
  folderMenuMaxHeight,
  folderMenuOptions,
  folderNameFrom,
} from "./session-folder-menu"

function folder(id: string, name: string): GatewayFolder {
  return { id, name, createdAt: "2026-12-01T00:00:00Z" }
}

describe("folder menu options", () => {
  it("lists folders by name and leaves out the chat's current folder", () => {
    const folders = [folder("1", "Zeta"), folder("2", "alpha"), folder("3", "Beta"), folder("4", "Gamma")]
    expect(folderMenuOptions(folders, "3").map((f) => f.name)).toEqual(["alpha", "Gamma", "Zeta"])
  })

  it("does not reorder the folders it was given", () => {
    const folders = [folder("1", "Zeta"), folder("2", "Alpha")]
    folderMenuOptions(folders, null)
    expect(folders.map((f) => f.name)).toEqual(["Zeta", "Alpha"])
  })

  it("caps the visible list at eight rows and scrolls the rest", () => {
    expect(FOLDER_MENU_VISIBLE_ROWS).toBe(8)
    expect(folderMenuMaxHeight()).toBe(`${8 * FOLDER_MENU_ROW_REM}rem`)
  })
})

describe("folder name validation", () => {
  it("trims the name", () => {
    expect(folderNameFrom("  Work  ")).toBe("Work")
  })

  it("rejects an empty or blank name", () => {
    expect(folderNameFrom("")).toBeNull()
    expect(folderNameFrom("   ")).toBeNull()
  })
})
