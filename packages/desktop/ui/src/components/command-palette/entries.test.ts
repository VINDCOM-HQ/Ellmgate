import { describe, expect, test } from "bun:test"
import type { CommandOption } from "@/context/actions/actions"
import {
  commandEntry,
  fileEntry,
  paletteCommands,
  recentPaths,
  sessionEntry,
  sessionPath,
  shortlistCommands,
  topLevelFiles,
  uniqueBy,
  workspaceDirectories,
} from "./entries"

const option = (id: string, extra: Partial<CommandOption> = {}): CommandOption => ({ id, title: id, ...extra })

describe("entry builders", () => {
  test("prefix ids by kind", () => {
    expect(commandEntry(option("chat:start", { keybind: "mod+n" }), "Commands")).toMatchObject({
      kind: "command",
      id: "command:chat:start",
      keybind: "mod+n",
      category: "Commands",
    })
    expect(fileEntry("src/a.ts", "Files")).toEqual({
      kind: "file",
      id: "file:src/a.ts",
      title: "src/a.ts",
      category: "Files",
      path: "src/a.ts",
    })
    expect(
      sessionEntry(
        { directory: "/w", id: "s1", title: "Chat", description: "Local : main", updated: "2026-11-17T01:30:00.000Z" },
        "Session",
      ),
    ).toMatchObject({
      kind: "session",
      id: "session:/w:s1",
      sessionId: "s1",
      directory: "/w",
      updated: "2026-11-17T01:30:00.000Z",
    })
  })
})

describe("uniqueBy", () => {
  test("keeps the first occurrence of each key", () => {
    expect(uniqueBy(["a", "b", "a", "c", "b"], (value) => value)).toEqual(["a", "b", "c"])
  })
})

describe("paletteCommands and shortlistCommands", () => {
  const options = [
    option("chat:next"),
    option("featured:fix"),
    option("files:find"),
    option("chat:start"),
    option("disabled.one", { disabled: true }),
    option("other"),
  ]

  test("drops disabled, suggested and files:find commands", () => {
    expect(paletteCommands(options).map((entry) => entry.id)).toEqual(["chat:next", "chat:start", "other"])
  })

  test("orders preferred commands by their shortlist position", () => {
    expect(shortlistCommands(paletteCommands(options)).map((entry) => entry.id)).toEqual(["chat:start", "chat:next"])
  })

  test("falls back to the first few commands when none are preferred", () => {
    const plain = ["a", "b", "c", "d", "e", "f"].map((id) => option(id))
    expect(shortlistCommands(plain).map((entry) => entry.id)).toEqual(["a", "b", "c", "d", "e"])
  })
})

describe("recentPaths", () => {
  test("puts the active tab first and skips duplicates and non-file tabs", () => {
    const pathOf = (tab: string) => (tab.startsWith("file://") ? tab.slice(7) : undefined)
    const tabs = ["file://a", "review", "file://b", "file://a", "file://c"]
    expect(recentPaths(tabs, "file://c", pathOf)).toEqual(["c", "a", "b"])
    expect(recentPaths(tabs, undefined, pathOf, 2)).toEqual(["a", "b"])
  })
})

describe("topLevelFiles", () => {
  test("lists files only, sorted, capped", () => {
    const nodes = [
      { type: "directory", path: "src" },
      { type: "file", path: "z.md" },
      { type: "file", path: "a.ts" },
    ]
    expect(topLevelFiles(nodes)).toEqual(["a.ts", "z.md"])
    expect(topLevelFiles(nodes, 1)).toEqual(["a.ts"])
  })
})

describe("workspaceDirectories", () => {
  test("uses the open directory when there is no project", () => {
    expect(workspaceDirectories("/w", undefined)).toEqual(["/w"])
    expect(workspaceDirectories("", undefined)).toEqual([])
  })

  test("lists the worktree and sandboxes and appends an unknown directory", () => {
    const project = { worktree: "/w", sandboxPaths: ["/s1"] }
    expect(workspaceDirectories("/s1", project)).toEqual(["/w", "/s1"])
    expect(workspaceDirectories("/x", project)).toEqual(["/w", "/s1", "/x"])
  })
})

describe("sessionPath", () => {
  test("encodes the directory segment", () => {
    expect(sessionPath("/w", "s1", (value) => `enc(${value})`)).toBe("/enc(/w)/session/s1")
  })
})
