import { describe, expect, it } from "bun:test"
import { ConsoleCookieNames } from "./console-cookie-names"

describe("ConsoleCookieNames", () => {
  it("uses the __Host- prefix whenever cookies are secure, and the plain names only for plain-http local development", () => {
    expect(ConsoleCookieNames.session(true)).toBe("__Host-session")
    expect(ConsoleCookieNames.csrf(true)).toBe("__Host-csrf")
    expect(ConsoleCookieNames.session(false)).toBe("__session")
    expect(ConsoleCookieNames.csrf(false)).toBe("__csrf")
  })

  it("reads exactly the named cookie and never a lookalike", () => {
    const header = "x__Host-session=forged; __Host-session=abc; __session=old"
    expect(ConsoleCookieNames.valueFrom(header, "__Host-session")).toBe("abc")
    expect(ConsoleCookieNames.valueFrom("__session=old", "__Host-session")).toBeNull()
    expect(ConsoleCookieNames.valueFrom("__Host-sessionX=1", "__Host-session")).toBeNull()
    expect(ConsoleCookieNames.valueFrom(null, "__session")).toBeNull()
    expect(ConsoleCookieNames.presentIn("a=1; __csrf=2", ConsoleCookieNames.ALL)).toBe(true)
    expect(ConsoleCookieNames.presentIn("a=1", ConsoleCookieNames.ALL)).toBe(false)
  })
})
