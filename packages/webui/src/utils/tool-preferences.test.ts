import { describe, expect, it } from "bun:test"
import { mergeToolPreferences } from "./tool-preferences"

describe("mergeToolPreferences", () => {
  it("adds Enterprise extension preferences beside the Community ones", () => {
    expect(mergeToolPreferences({ web_search: true }, { extension_tool: true })).toEqual({
      web_search: true,
      extension_tool: true,
    })
  })

  it("keeps the Community web_search value when the extension disagrees", () => {
    expect(mergeToolPreferences({ web_search: false }, { web_search: true })).toEqual({ web_search: false })
  })

  it("never lets the extension turn web_search on when the admin policy removed it", () => {
    expect(mergeToolPreferences({}, { web_search: true, extension_tool: false })).toEqual({ extension_tool: false })
  })

  it("does not mutate either input", () => {
    const community = Object.freeze({ web_search: true })
    const extension = Object.freeze({ other: true })
    mergeToolPreferences(community, extension)
    expect(community).toEqual({ web_search: true })
    expect(extension).toEqual({ other: true })
  })
})
