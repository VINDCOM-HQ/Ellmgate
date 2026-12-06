import { describe, expect, it } from "bun:test"
import { stripCallbackQuery } from "./callback-query"

function recordingHistory() {
  const calls: string[] = []
  return { calls, history: { replaceState: (_data: null, _unused: string, url: string) => void calls.push(url) } }
}

describe("stripCallbackQuery", () => {
  it("removes the OAuth query from the Discord callback path", () => {
    const { calls, history } = recordingHistory()
    const stripped = stripCallbackQuery(
      { pathname: "/account/discord-callback", search: "?code=secret-code&state=secret-state" },
      history,
    )
    expect(stripped).toBe(true)
    expect(calls).toEqual(["/account/discord-callback"])
  })

  it("leaves the callback path alone when it has no query", () => {
    const { calls, history } = recordingHistory()
    expect(stripCallbackQuery({ pathname: "/account/discord-callback", search: "" }, history)).toBe(false)
    expect(calls).toEqual([])
  })

  it("leaves the query of every other path alone", () => {
    const { calls, history } = recordingHistory()
    expect(stripCallbackQuery({ pathname: "/account/connections", search: "?code=keep" }, history)).toBe(false)
    expect(stripCallbackQuery({ pathname: "/sessions", search: "?page=2" }, history)).toBe(false)
    expect(calls).toEqual([])
  })
})
