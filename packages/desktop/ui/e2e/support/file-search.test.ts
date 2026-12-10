import { describe, expect, it } from "bun:test"
import { FILE_SEARCH_PATH, answersFileSearch } from "./file-search"

const proxied = (query: string, kind = "file") =>
  `http://127.0.0.1:3333/__engine${FILE_SEARCH_PATH}?query=${encodeURIComponent(query)}&kind=${kind}`

describe("the engine answer a file search waits for", () => {
  it("matches the search for the typed query behind the engine proxy", () => {
    expect(answersFileSearch(proxied("package.json"), "package.json")).toBe(true)
    expect(answersFileSearch(proxied("packages/desktop/package.json", "any"), "packages/desktop/package.json")).toBe(
      true,
    )
  })

  it("treats Windows separators in the typed query like the forward slashes the app sends", () => {
    expect(answersFileSearch(proxied("packages/desktop/package.json", "any"), "packages\\desktop\\package.json")).toBe(
      true,
    )
  })

  it("ignores searches for an earlier or a different query", () => {
    expect(answersFileSearch(proxied("package"), "package.json")).toBe(false)
    expect(answersFileSearch(proxied(""), "package.json")).toBe(false)
    expect(answersFileSearch(proxied("readme.md"), "package.json")).toBe(false)
  })

  it("ignores other engine routes that carry the same query", () => {
    expect(
      answersFileSearch(
        `http://127.0.0.1:3333/__engine/api/v1/sessions?query=${encodeURIComponent("package.json")}`,
        "package.json",
      ),
    ).toBe(false)
  })
})
