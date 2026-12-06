import { describe, expect, test } from "bun:test"
import { homeRelative } from "./session-status-path"

describe("homeRelative", () => {
  test("abbreviates the home directory", () => {
    expect(homeRelative("/home/dev/repo", "/home/dev")).toBe("~/repo")
  })

  test("leaves other paths alone", () => {
    expect(homeRelative("/srv/repo", "/home/dev")).toBe("/srv/repo")
    expect(homeRelative("/srv/repo", undefined)).toBe("/srv/repo")
    expect(homeRelative(undefined, "/home/dev")).toBe("")
  })
})
