import { describe, expect, test } from "bun:test"
import {
  displayPath,
  homeRelative,
  joinPath,
  looksLikePath,
  parentOf,
  queryMode,
  rootOf,
  sanitizeQuery,
  scopeQuery,
  searchText,
  stripTrailingSlash,
  toForwardSlashes,
  withDriveRoot,
} from "./paths"

describe("sanitizeQuery", () => {
  test("keeps the first line without control characters", () => {
    expect(sanitizeQuery("  ~/code\u0007\nsecond")).toBe("~/code")
    expect(sanitizeQuery(undefined)).toBe("")
  })
})

describe("slash normalisation", () => {
  test("collapses repeated slashes but keeps UNC prefixes", () => {
    expect(toForwardSlashes("C:\\Users\\\\me")).toBe("C:/Users/me")
    expect(toForwardSlashes("\\\\server\\share")).toBe("//server/share")
    expect(toForwardSlashes("///a//b")).toBe("/a/b")
  })

  test("turns bare drives into drive roots", () => {
    expect(withDriveRoot("D:")).toBe("D:/")
    expect(withDriveRoot("D:/x")).toBe("D:/x")
  })

  test("strips trailing slashes except on roots", () => {
    expect(stripTrailingSlash("/a/b/")).toBe("/a/b")
    expect(stripTrailingSlash("/")).toBe("/")
    expect(stripTrailingSlash("C:")).toBe("C:/")
    expect(stripTrailingSlash("//")).toBe("//")
  })
})

describe("joinPath", () => {
  test("joins with a single separator", () => {
    expect(joinPath("/a/", "/b/")).toBe("/a/b")
    expect(joinPath("C:/", "x")).toBe("C:/x")
    expect(joinPath(undefined, "x")).toBe("x")
    expect(joinPath("/a", "")).toBe("/a")
  })
})

describe("roots and parents", () => {
  test("rootOf recognises posix, UNC and drive roots", () => {
    expect(rootOf("/x")).toBe("/")
    expect(rootOf("//srv/x")).toBe("//")
    expect(rootOf("e:/x")).toBe("e:/")
    expect(rootOf("x/y")).toBe("")
  })

  test("parentOf climbs one level and stops at roots", () => {
    expect(parentOf("/a/b")).toBe("/a")
    expect(parentOf("/a")).toBe("/")
    expect(parentOf("C:/a")).toBe("C:/")
    expect(parentOf("C:/")).toBe("C:/")
    expect(parentOf("/")).toBe("/")
  })
})

describe("query interpretation", () => {
  test("queryMode classifies input", () => {
    expect(queryMode("")).toBe("relative")
    expect(queryMode("~/x")).toBe("tilde")
    expect(queryMode("/x")).toBe("absolute")
    expect(queryMode("src")).toBe("relative")
  })

  test("looksLikePath spots paths", () => {
    expect(looksLikePath("src")).toBe(false)
    expect(looksLikePath("src/app")).toBe(true)
    expect(looksLikePath("~")).toBe(true)
    expect(looksLikePath("C:")).toBe(true)
  })

  test("scopeQuery anchors the query at the right directory", () => {
    expect(scopeQuery("x", undefined, "/home/me")).toBeUndefined()
    expect(scopeQuery("", "/start/", "/home/me")).toEqual({ directory: "/start", path: "" })
    expect(scopeQuery("~", "/start", "/home/me")).toEqual({ directory: "/home/me", path: "" })
    expect(scopeQuery("~/dev", "/start", "/home/me")).toEqual({ directory: "/home/me", path: "dev" })
    expect(scopeQuery("/etc/x", "/start", "/home/me")).toEqual({ directory: "/", path: "etc/x" })
    expect(scopeQuery("D:\\work", "/start", "/home/me")).toEqual({ directory: "D:/", path: "work" })
    expect(scopeQuery("src", "/start", "/home/me")).toEqual({ directory: "/start", path: "src" })
  })
})

describe("display", () => {
  test("homeRelative abbreviates paths under home case-insensitively", () => {
    expect(homeRelative("/Home/Me/dev", "/home/me")).toBe("~/dev")
    expect(homeRelative("/home/me", "/home/me/")).toBe("~")
    expect(homeRelative("/other", "/home/me")).toBe("")
    expect(homeRelative("/home/me", undefined)).toBe("")
  })

  test("displayPath keeps absolute input absolute", () => {
    expect(displayPath("/home/me/dev", "/home", "/home/me")).toBe("/home/me/dev")
    expect(displayPath("/home/me/dev", "dev", "/home/me")).toBe("~/dev")
    expect(displayPath("/srv/app", "app", "/home/me")).toBe("/srv/app")
  })

  test("searchText lists every way the directory can be typed", () => {
    expect(searchText("/home/me/dev/", "/home/me").split("\n")).toEqual([
      "/home/me/dev",
      "/home/me/dev/",
      "~/dev",
      "~/dev/",
      "dev",
    ])
  })
})
