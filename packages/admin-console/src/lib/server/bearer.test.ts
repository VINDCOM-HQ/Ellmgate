import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"
import { bearerFromAuthorization, presentedBearer } from "#lib/server/bearer.ts"

function bearer(authorization: string | null): string | null {
  const headers = new Headers()
  if (authorization !== null) headers.set("authorization", authorization)
  return presentedBearer(new Request("http://localhost/api/v1/models", { headers }))
}

describe("presentedBearer", () => {
  it("accepts any case of the scheme", () => {
    expect(bearer("Bearer abc.def")).toBe("abc.def")
    expect(bearer("bearer abc")).toBe("abc")
    expect(bearer("BEARER abc")).toBe("abc")
  })

  it("accepts extra whitespace between the scheme and the token", () => {
    expect(bearer("Bearer   abc")).toBe("abc")
    expect(bearer("bearer \t abc")).toBe("abc")
    expect(bearer("  Bearer abc  ")).toBe("abc")
  })

  it("returns null for a missing header, another scheme or no token", () => {
    expect(bearer(null)).toBeNull()
    expect(bearer("Basic abc")).toBeNull()
    expect(bearer("Bearerabc")).toBeNull()
    expect(bearer("Bearer")).toBeNull()
    expect(bearer("Bearer    ")).toBeNull()
  })
})

describe("bearerFromAuthorization", () => {
  it("parses a header value the same way as a request", () => {
    expect(bearerFromAuthorization("bearer  abc ")).toBe("abc")
    expect(bearerFromAuthorization("Basic abc")).toBeNull()
    expect(bearerFromAuthorization(undefined)).toBeNull()
    expect(bearerFromAuthorization(null)).toBeNull()
  })
})

const SRC = join(import.meta.dir, "..", "..")
const PARSER = join(SRC, "lib", "server", "bearer.ts")
const SCOPES = [join(SRC, "lib", "server"), join(SRC, "routes"), join(SRC, "hooks.server.ts")]

const HAND_ROLLED_BEARER = [
  /["'`]bearer\s+["'`]/i,
  /\.(?:startsWith|indexOf|includes|slice|substring)\(\s*["'`]bearer/i,
  /\/(?:\^|\(\?:)?\s*bearer(?:\\s|\s|\[|\()/i,
  /new RegExp\(\s*["'`]\^?\s*bearer/i,
]

export function handRollsBearerParsing(source: string): boolean {
  return HAND_ROLLED_BEARER.some((pattern) => pattern.test(source))
}

function sourceFiles(path: string): string[] {
  if (path.endsWith(".ts")) return /\.test(-support|-fixture)?\.ts$/.test(path) ? [] : [path]
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() || entry.name.endsWith(".ts") ? sourceFiles(join(path, entry.name)) : [],
  )
}

describe("one bearer parser", () => {
  it("catches every hand-rolled form of the scheme check", () => {
    for (const source of [
      `header.startsWith("Bearer ")`,
      `header.startsWith('bearer ')`,
      "const BEARER_PREFIX = `Bearer `",
      `const PREFIX = "BEARER "`,
      `authorization.slice("Bearer ".length)`,
      `header.toLowerCase().startsWith("bearer")`,
      String.raw`/^Bearer\s+(.+)$/i.exec(header)`,
      `/^bearer (.+)$/.exec(header)`,
      String.raw`new RegExp("^Bearer\\s+")`,
    ]) {
      expect([source, handRollsBearerParsing(source)]).toEqual([source, true])
    }
  })

  it("leaves outbound headers and prose alone", () => {
    for (const source of [
      "headers: { Authorization: `Bearer ${token}` }",
      `const scheme = "Bearer"`,
      `logger.debug("bearer auto-provision skipped")`,
    ]) {
      expect([source, handRollsBearerParsing(source)]).toEqual([source, false])
    }
  })

  it("no server source parses the Authorization header outside the shared parser", () => {
    const offenders = SCOPES.flatMap(sourceFiles).filter(
      (file) => file !== PARSER && handRollsBearerParsing(readFileSync(file, "utf8")),
    )
    expect(offenders.map((file) => relative(SRC, file))).toEqual([])
  })
})
