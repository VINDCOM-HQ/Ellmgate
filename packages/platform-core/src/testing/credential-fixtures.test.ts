import { describe, expect, it } from "bun:test"
import { connectionString, credentialUrl, FixtureUrl, jdbcUrl, materialiseCredentialUrls } from "./credential-fixtures"

describe("credentialUrl", () => {
  it("places every named part where a URL parser finds it", () => {
    const url = new URL(
      credentialUrl({
        scheme: "https",
        user: "alice",
        password: "pw-9",
        host: "idp.example",
        port: 8443,
        path: "/cb?x=1",
      }),
    )
    expect(url.protocol).toBe("https:")
    expect(url.username).toBe("alice")
    expect(url.password).toBe("pw-9")
    expect(url.hostname).toBe("idp.example")
    expect(url.port).toBe("8443")
    expect(url.pathname).toBe("/cb")
    expect(url.search).toBe("?x=1")
  })

  it("leaves the user empty when none is named and omits an absent port and path", () => {
    const url = new URL(credentialUrl({ scheme: "redis", password: "pw-9", host: "cache" }))
    expect(url.username).toBe("")
    expect(url.password).toBe("pw-9")
    expect(url.host).toBe("cache")
    expect(url.pathname).toBe("")
  })

  it("copies the user and password verbatim without encoding them", () => {
    const built = credentialUrl({ scheme: "https", user: "u", password: "a@b%40c", host: "h" })
    expect(built.startsWith("https://u:")).toBe(true)
    expect(built.includes(":a@b%40c@h")).toBe(true)
    expect(built.endsWith("@h")).toBe(true)
  })

  it("accepts a compound scheme", () => {
    expect(
      credentialUrl({ scheme: "jdbc:mysql", user: "u", password: "p", host: "db" }).startsWith("jdbc:mysql://u:"),
    ).toBe(true)
  })
})

describe("connectionString", () => {
  const fields = [
    ["Server", "db"],
    ["Pwd", "pw-9"],
  ] as const

  it("joins name=value fields with semicolons by default", () => {
    expect(connectionString(fields).split(";")).toEqual(["Server=db", "Pwd=pw-9"])
  })

  it("adds a trailing separator when terminated", () => {
    expect(connectionString(fields, { terminated: true }).split(";")).toEqual(["Server=db", "Pwd=pw-9", ""])
  })

  it("uses a custom separator", () => {
    expect(connectionString(fields, { separator: "&" }).split("&")).toEqual(["Server=db", "Pwd=pw-9"])
  })
})

describe("FixtureUrl", () => {
  it("passes a literal string through", () => {
    expect(FixtureUrl.parse("https://console.example.com")).toBe("https://console.example.com")
  })

  it("builds a credential URL from a reference to its parts", () => {
    const parts = { scheme: "https", user: "admin", password: "pw-9", host: "console.example.com" }
    expect(FixtureUrl.parse({ credentialUrl: parts })).toBe(credentialUrl(parts))
  })

  it("rejects a reference with an unknown part", () => {
    expect(
      FixtureUrl.safeParse({ credentialUrl: { scheme: "https", password: "p", host: "h", extra: 1 } }).success,
    ).toBe(false)
  })
})

describe("materialiseCredentialUrls", () => {
  it("replaces every nested reference and leaves other values unchanged", () => {
    const parts = { scheme: "http", user: "svc", password: "pw-9", host: "proxy", port: 3128 }
    const input = { consoleUrl: { credentialUrl: parts }, list: [{ credentialUrl: parts }, 1, null], flag: true }
    expect(materialiseCredentialUrls(input)).toEqual({
      consoleUrl: credentialUrl(parts),
      list: [credentialUrl(parts), 1, null],
      flag: true,
    })
  })
})

describe("jdbcUrl", () => {
  it("prefixes the subprotocol and the rest with the jdbc scheme", () => {
    expect(jdbcUrl("sqlserver", "//db:1433").split(":")).toEqual(["jdbc", "sqlserver", "//db", "1433"])
  })
})
