import { afterEach, describe, expect, it } from "bun:test"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { freshState } from "../stack/state"
import { findLeaks, keyNeedles, ownerCredentialNeedles, scrub, stateNeedles } from "./leaks"

const dirs: ScratchDir[] = []

function scratchPath(prefix: string): string {
  const dir = createScratchDirSync(prefix)
  dirs.push(dir)
  return dir.path
}

function scratch(): string {
  const dir = scratchPath("conformance-leaks")
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) removeScratchDirSync(dir)
})

const ENROLMENT_TOKEN = `egt_11111111-0000-4000-8000-222222222222.${"s".repeat(43)}`

describe("enrolment tokens", () => {
  it("scrubs a device enrolment token from output and finds one in logs", () => {
    expect(scrub(`link ellmgate://enrol#token=${ENROLMENT_TOKEN} end`, [])).toBe(
      "link ellmgate://enrol#token=<redacted: a device enrolment token> end",
    )
    const dir = scratch()
    mkdirSync(join(dir, "logs"))
    writeFileSync(join(dir, "logs", "engine.log"), `prepared ${ENROLMENT_TOKEN}`)
    expect(findLeaks([dir], [])).toEqual([{ file: join("logs", "engine.log"), label: "a device enrolment token" }])
  })
})

describe("findLeaks", () => {
  const needle = { label: "the setup token", value: "a".repeat(64) }

  it("names the file and the secret without printing the value", () => {
    const dir = scratch()
    mkdirSync(join(dir, "logs"))
    writeFileSync(join(dir, "logs", "console.log"), `started with ${"a".repeat(64)}`)
    const leaks = findLeaks([dir], [needle])
    expect(leaks).toEqual([{ file: join("logs", "console.log"), label: "the setup token" }])
    expect(JSON.stringify(leaks)).not.toContain("a".repeat(64))
  })

  it("skips the state file, which holds the secrets by design", () => {
    const dir = scratch()
    writeFileSync(join(dir, "state.json"), "a".repeat(64))
    expect(findLeaks([dir], [needle])).toEqual([])
  })

  it("flags token-shaped strings in logs and reports but not in other stack files", () => {
    const dir = scratch()
    const token = `eyJ${"x".repeat(20)}.eyJ${"y".repeat(20)}.${"z".repeat(30)}`
    mkdirSync(join(dir, "logs"))
    mkdirSync(join(dir, "engine"))
    writeFileSync(join(dir, "logs", "gateway.log"), `bearer ${token}`)
    writeFileSync(join(dir, "engine", "store.db"), token)
    const report = join(dir, "report.json")
    writeFileSync(report, `{"key":"igk_${"k".repeat(24)}"}`)
    expect(findLeaks([dir, report], [])).toEqual(
      expect.arrayContaining([
        { file: join("logs", "gateway.log"), label: "a signed token (JWT)" },
        { file: "report.json", label: "an integration access key" },
      ]),
    )
    expect(findLeaks([join(dir, "engine")], [])).toEqual([])
  })

  it("ignores missing paths and values too short to mean anything", () => {
    const dir = scratch()
    writeFileSync(join(dir, "notes.txt"), "short")
    expect(findLeaks([join(dir, "missing"), dir], [{ label: "short", value: "short" }])).toEqual([])
  })
})

describe("keyNeedles", () => {
  it("uses only the provider keys that are set", () => {
    expect(keyNeedles({ A: "  value-one-long-enough ", B: "", C: undefined }, ["A", "B", "C"])).toEqual([
      { label: "A", value: "value-one-long-enough" },
    ])
  })
})

describe("scrub", () => {
  it("replaces known secrets and token-shaped strings with their labels", () => {
    const token = `eyJ${"x".repeat(20)}.eyJ${"y".repeat(20)}.${"z".repeat(30)}`
    const text = `refused (${"a".repeat(64)}) with ${token} and ${token}`
    expect(scrub(text, [{ label: "the setup token", value: "a".repeat(64) }])).toBe(
      "refused (<redacted: the setup token>) with <redacted: a signed token (JWT)> and <redacted: a signed token (JWT)>",
    )
  })
})

describe("kept owner credentials", () => {
  it("looks for the owner's kept cookies and tokens, and skips the verified build copies", () => {
    const base = freshState({})
    const state = {
      ...base,
      ownerCredentials: {
        consoleCookies: { __session: "s".repeat(40) },
        webui: { accessToken: "w".repeat(40), refreshToken: "r".repeat(40), expiresAtMs: 1 },
        engine: { accessToken: "e".repeat(40), refreshToken: null, expiresAtMs: 1 },
      },
    }
    expect(ownerCredentialNeedles(state).map((needle) => needle.label)).toEqual([
      "the owner's kept console cookie __session",
      "the owner's kept webui access token",
      "the owner's kept webui refresh token",
      "the owner's kept engine access token",
    ])
    expect(stateNeedles(state).map((needle) => needle.value)).toContain("r".repeat(40))
    const dir = scratch()
    mkdirSync(join(dir, "logs"))
    mkdirSync(join(dir, "builds", "ellmgate-engine-test-clock"), { recursive: true })
    writeFileSync(join(dir, "builds", "ellmgate-engine-test-clock", "ellmgate-engine.exe"), "r".repeat(40))
    writeFileSync(join(dir, "logs", "runner.log"), `refresh ${"r".repeat(40)}`)
    expect(findLeaks([dir], ownerCredentialNeedles(state))).toEqual([
      { file: join("logs", "runner.log"), label: "the owner's kept webui refresh token" },
    ])
  })
})
