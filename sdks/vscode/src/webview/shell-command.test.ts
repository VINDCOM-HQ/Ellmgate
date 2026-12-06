import { describe, it, expect } from "bun:test"
import { shellCommandFrom } from "./shell-command"

describe("shellCommandFrom", () => {
  it("extracts the command after a leading !", () => {
    expect(shellCommandFrom("!echo hi")).toBe("echo hi")
  })

  it("trims whitespace between ! and the command", () => {
    expect(shellCommandFrom("!   npm test  ")).toBe("npm test")
  })

  it("returns empty for a bare !", () => {
    expect(shellCommandFrom("!")).toBe("")
  })

  it("returns empty for ! followed only by whitespace", () => {
    expect(shellCommandFrom("!   ")).toBe("")
  })

  it("returns empty for text that does not start with !", () => {
    expect(shellCommandFrom("echo hi")).toBe("")
  })

  it("does not treat a ! appearing mid-string as shell mode", () => {
    expect(shellCommandFrom("look at foo!bar")).toBe("")
  })
})
