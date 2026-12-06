import { describe, expect, it } from "bun:test"
import { currentTrail, type TrailEntry } from "./sidebar-trail"

const link = (label: string, isCurrent = false): TrailEntry => ({ type: "link", label, isCurrent })
const group = (label: string, entries: readonly TrailEntry[]): TrailEntry => ({ type: "group", label, entries })

describe("currentTrail", () => {
  it("returns no trail for a top-level page", () => {
    expect(currentTrail([link("Intro", true), group("Apps", [link("TUI")])])).toEqual([])
  })

  it("returns the group labels that lead to the current page", () => {
    const sidebar = [
      link("Intro"),
      group("Admin Console", [group("People and access", [link("Users"), link("Roles", true)])]),
    ]
    expect(currentTrail(sidebar)).toEqual(["Admin Console", "People and access"])
  })

  it("returns no trail when no page is current", () => {
    expect(currentTrail([group("Apps", [link("TUI"), link("Desktop")])])).toEqual([])
  })
})
