import { describe, expect, it } from "bun:test"
import { isPersonaColor, personaColorPayload } from "./persona-form"

describe("isPersonaColor", () => {
  it("accepts six-digit hex colours in either case", () => {
    expect(isPersonaColor("#3498DB")).toBe(true)
    expect(isPersonaColor("#a1b2c3")).toBe(true)
  })

  it("rejects anything else", () => {
    for (const value of ["", "3498DB", "#349", "#3498DBFF", "#zzzzzz", "red", "#3498DB;color:red"]) {
      expect(isPersonaColor(value)).toBe(false)
    }
  })
})

describe("personaColorPayload", () => {
  it("sends a valid colour", () => {
    expect(personaColorPayload(" #3498db ", false)).toBe("#3498db")
    expect(personaColorPayload("#3498DB", true)).toBe("#3498DB")
  })

  it("clears the colour when an existing persona's colour is emptied", () => {
    expect(personaColorPayload("", true)).toBeNull()
  })

  it("leaves the colour out for a new persona without one or for invalid input", () => {
    expect(personaColorPayload("", false)).toBeUndefined()
    expect(personaColorPayload("#12", true)).toBeUndefined()
  })
})
