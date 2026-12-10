import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import {
  WIKI_FIXTURE_PATH,
  WIKI_FIXTURE_SESSIONS_PATH,
  answerWikiFixture,
  wikiFixtureHarnessApplies,
  type WikiFixtureDeps,
  type WikiFixtureMintRequest,
} from "../scripts/vite-e2e-wiki-fixture"

const minted: string[] = []
const requests: WikiFixtureMintRequest[] = []

function deps(enabled: boolean): WikiFixtureDeps {
  return {
    enabled: async () => enabled,
    mint: async (request) => {
      const { role } = request
      minted.push(role)
      requests.push(request)
      return {
        sessionId: `fixture-session-${minted.length}`,
        csrfToken: "fixture-csrf",
        tenantId: "eeeeeeee-0000-4000-8000-e2e0000000e1",
        role,
        enterprise: role === "enterprise",
      }
    },
  }
}

const answer = (method: string, path: string, body: string, enabled = true) =>
  answerWikiFixture({ method, path, readBody: async () => body }, deps(enabled))

describe("e2e wiki fixture harness endpoint", () => {
  it("lives outside the console route tree, so no production build carries it", () => {
    const routes = join(import.meta.dir, "..", "src", "routes")
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name)
        return statSync(path).isDirectory() ? files(path) : [path]
      })
    const offenders = files(routes).filter(
      (file) => file.includes("e2e-wiki-fixture") || readFileSync(file, "utf8").includes("mintE2eWikiFixtureSession"),
    )
    expect(offenders).toEqual([])
    expect(WIKI_FIXTURE_PATH.startsWith("/api/")).toBe(false)
  })

  it("applies only to the dev server with the fixture flag", () => {
    expect(wikiFixtureHarnessApplies("serve", { E2E_WIKI_FIXTURE: "1" })).toBe(true)
    expect(wikiFixtureHarnessApplies("build", { E2E_WIKI_FIXTURE: "1" })).toBe(false)
    expect(wikiFixtureHarnessApplies("serve", {})).toBe(false)
    expect(wikiFixtureHarnessApplies("serve", { E2E_WIKI_FIXTURE: "true" })).toBe(false)
  })

  it("passes on every other path", async () => {
    expect(await answer("GET", "/api/v1/agents", "")).toBeNull()
    expect(await answer("GET", "/__e2e/other", "")).toBeNull()
  })

  it("is 404 when the fixture is not enabled", async () => {
    minted.length = 0
    expect((await answer("GET", WIKI_FIXTURE_PATH, "", false))?.status).toBe(404)
    expect((await answer("POST", WIKI_FIXTURE_SESSIONS_PATH, '{"role":"enterprise"}', false))?.status).toBe(404)
    expect(minted).toEqual([])
  })

  it("reports the roles it can mint", async () => {
    const reply = await answer("GET", WIKI_FIXTURE_PATH, "")
    expect(reply).toEqual({ status: 200, body: { data: { enabled: true, roles: ["community", "enterprise"] } } })
  })

  it("mints a fixture session with 201", async () => {
    minted.length = 0
    const reply = await answer("POST", WIKI_FIXTURE_SESSIONS_PATH, '{"role":"enterprise"}')
    expect(reply?.status).toBe(201)
    expect(reply?.body).toMatchObject({ data: { sessionId: "fixture-session-1", role: "enterprise", enterprise: true } })
    expect(minted).toEqual(["enterprise"])
  })

  it("mints the session for the Playwright worker that asked", async () => {
    requests.length = 0
    expect((await answer("POST", WIKI_FIXTURE_SESSIONS_PATH, '{"role":"enterprise","worker":3}'))?.status).toBe(201)
    expect((await answer("POST", WIKI_FIXTURE_SESSIONS_PATH, '{"role":"enterprise"}'))?.status).toBe(201)
    expect(requests.map((request) => request.worker)).toEqual([3, undefined])
  })

  it("mints a session that also holds the AI Administrator role only when asked", async () => {
    requests.length = 0
    const body = '{"role":"enterprise","worker":1,"withAiAdministrator":true}'
    expect((await answer("POST", WIKI_FIXTURE_SESSIONS_PATH, body))?.status).toBe(201)
    expect((await answer("POST", WIKI_FIXTURE_SESSIONS_PATH, '{"role":"enterprise","worker":1}'))?.status).toBe(201)
    expect(requests.map((request) => request.withAiAdministrator)).toEqual([true, undefined])
  })

  it("refuses an unknown role, an unknown field, a worker that is not a small whole number or a body that is not JSON with 400", async () => {
    minted.length = 0
    for (const body of [
      '{"role":"owner"}',
      '{"role":"community","tenantId":"x"}',
      '{"role":"enterprise","worker":-1}',
      '{"role":"enterprise","worker":1.5}',
      '{"role":"enterprise","worker":"1"}',
      '{"role":"enterprise","worker":64}',
      '{"role":"enterprise","withAiAdministrator":"yes"}',
      "{",
    ]) {
      expect((await answer("POST", WIKI_FIXTURE_SESSIONS_PATH, body))?.status).toBe(400)
    }
    expect(minted).toEqual([])
  })

  it("answers 405 to a method the path does not serve", async () => {
    expect((await answer("POST", WIKI_FIXTURE_PATH, ""))?.status).toBe(405)
    expect((await answer("GET", WIKI_FIXTURE_SESSIONS_PATH, ""))?.status).toBe(405)
  })
})
