import { describe, expect, it } from "bun:test"
import {
  directoryFromSlug,
  workspaceRoute,
  workspaceSlug,
  projectSlugFromUrl,
  sessionIdFromUrl,
  sessionRoute,
  sessionUrlPattern,
} from "./routes"

describe("e2e routes", () => {
  const directory = "/tmp/e2e project"

  it("round-trips a directory through its slug", () => {
    expect(directoryFromSlug(workspaceSlug(directory))).toBe(directory)
  })

  it("builds project and session paths", () => {
    const slug = workspaceSlug(directory)
    expect(workspaceRoute(directory)).toBe(`/${slug}`)
    expect(sessionRoute(directory)).toBe(`/${slug}/session`)
    expect(sessionRoute(directory, "ses_1")).toBe(`/${slug}/session/ses_1`)
  })

  it("reads the session id from absolute and relative urls", () => {
    expect(sessionIdFromUrl("http://127.0.0.1:3333/abc/session/ses_9?x=1")).toBe("ses_9")
    expect(sessionIdFromUrl("/abc/session/ses_2#top")).toBe("ses_2")
    expect(sessionIdFromUrl("http://127.0.0.1:3333/abc/session")).toBeUndefined()
    expect(sessionIdFromUrl("http://127.0.0.1:3333/")).toBeUndefined()
  })

  it("reads the project slug that owns the session route", () => {
    expect(projectSlugFromUrl("http://127.0.0.1:3333/c2x1Zw/session/ses_1")).toBe("c2x1Zw")
    expect(projectSlugFromUrl("http://127.0.0.1:3333/c2x1Zw/session")).toBe("c2x1Zw")
    expect(projectSlugFromUrl("http://127.0.0.1:3333/session")).toBeUndefined()
  })

  it("matches session urls only for the named project and session", () => {
    const anyInProject = sessionUrlPattern("a-b_c")
    expect(anyInProject.test("http://h/a-b_c/session")).toBe(true)
    expect(anyInProject.test("http://h/zzz/session")).toBe(false)

    const exact = sessionUrlPattern("a-b_c", "ses_1")
    expect(exact.test("http://h/a-b_c/session/ses_1")).toBe(true)
    expect(exact.test("http://h/a-b_c/session/ses_1?tab=x")).toBe(true)
    expect(exact.test("http://h/a-b_c/session/ses_10")).toBe(false)
  })
})
