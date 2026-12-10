import { describe, expect, it } from "bun:test"
import {
  WORKSPACE_HEADER,
  WORKSPACE_PATHS_PATH,
  answers,
  asksForProjectFolder,
  sessionDataPaths,
  sessionMessagesPath,
} from "./session-load"

describe("session data the session view waits for", () => {
  it("waits for the workspace paths when no session is named", () => {
    expect(sessionDataPaths()).toEqual([WORKSPACE_PATHS_PATH])
  })

  it("also waits for the named session's transcript", () => {
    expect(sessionDataPaths("sn_1")).toEqual([WORKSPACE_PATHS_PATH, "/api/v1/sessions/sn_1/messages"])
  })

  it("matches a response by path behind the engine proxy and ignores the query", () => {
    expect(answers("http://127.0.0.1:3333/__engine/api/v1/workspaces/current/paths", WORKSPACE_PATHS_PATH)).toBe(true)
    expect(
      answers("http://127.0.0.1:3333/__engine/api/v1/sessions/sn_1/messages?limit=500", sessionMessagesPath("sn_1")),
    ).toBe(true)
    expect(answers("http://127.0.0.1:3333/__engine/api/v1/sessions/sn_2/messages", sessionMessagesPath("sn_1"))).toBe(
      false,
    )
    expect(answers("http://127.0.0.1:3333/__engine/api/v1/workspaces/current/vcs", WORKSPACE_PATHS_PATH)).toBe(false)
  })

  it("holds only the project's own folder request, not the app-wide one", () => {
    const url = "http://127.0.0.1:3333/__engine/api/v1/workspaces/current/paths"
    expect(asksForProjectFolder(url, { [WORKSPACE_HEADER]: "%2Frepo" })).toBe(true)
    expect(asksForProjectFolder(url, {})).toBe(false)
    expect(
      asksForProjectFolder("http://127.0.0.1:3333/__engine/api/v1/workspaces/current/vcs", {
        [WORKSPACE_HEADER]: "%2Frepo",
      }),
    ).toBe(false)
  })
})
