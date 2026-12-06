import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

const MODULE_DIR = import.meta.dir
const ROUTE = join(import.meta.dir, "..", "..", "..", "routes", "api", "oidc", "authorize-challenge", "+server.ts")
const LOG_CALL = /\b(?:logger|console)\.\w+\(/
const AUDIT_START = /\baudit\w*\(/g
const SECRET_REFERENCE = /\.(?:password|newPassword|authSession)\b|\b(?:password|newPassword|authSession)\s*[,}]/

function balancedCall(text: string, open: number): string {
  const closing = [...text.slice(open)].reduce(
    (found, char, index) => {
      if (found.end >= 0) return found
      const depth = char === "(" ? found.depth + 1 : char === ")" ? found.depth - 1 : found.depth
      return { depth, end: depth === 0 ? index : -1 }
    },
    { depth: 0, end: -1 },
  )
  return text.slice(open, open + closing.end + 1)
}

function auditCalls(text: string): readonly string[] {
  return [...text.matchAll(AUDIT_START)].map((match) => balancedCall(text, (match.index ?? 0) + match[0].length - 1))
}

function productionSources(): ReadonlyArray<{ readonly path: string; readonly text: string }> {
  const modules = readdirSync(MODULE_DIR)
    .filter((name) => name.endsWith(".ts") && !name.includes(".test"))
    .map((name) => join(MODULE_DIR, name))
  return [...modules, ROUTE].map((path) => ({ path, text: readFileSync(path, "utf8") }))
}

describe("the authorization challenge never logs a secret", () => {
  it("has no log calls at all in the endpoint or its modules", () => {
    const sources = productionSources()
    expect(sources.length).toBeGreaterThanOrEqual(8)
    for (const source of sources) expect(LOG_CALL.test(source.text), source.path).toBe(false)
  })

  it("never passes a password or a sign-in session to an audit call", () => {
    const calls = productionSources().flatMap((source) => auditCalls(source.text).map((call) => ({ ...source, call })))
    expect(calls.length).toBeGreaterThanOrEqual(4)
    for (const { path, call } of calls) expect(SECRET_REFERENCE.test(call), `${path}: ${call}`).toBe(false)
  })
})
