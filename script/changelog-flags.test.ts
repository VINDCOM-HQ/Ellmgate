import { describe, expect, test } from "bun:test"
import { readChangelogRange } from "./changelog-flags"

describe("readChangelogRange", () => {
  test("defaults to HEAD with no start release", () => {
    expect(readChangelogRange([])).toEqual({ until: "HEAD", wantsHelp: false })
  })

  test("reads long, short and inline spellings", () => {
    expect(readChangelogRange(["--from", "1.2.0", "-t", "main"])).toEqual({
      since: "1.2.0",
      until: "main",
      wantsHelp: false,
    })
    expect(readChangelogRange(["-f", "1.0.0", "--to=v2"])).toEqual({ since: "1.0.0", until: "v2", wantsHelp: false })
  })

  test("recognises help", () => {
    expect(readChangelogRange(["-h"]).wantsHelp).toBe(true)
    expect(readChangelogRange(["--help"]).wantsHelp).toBe(true)
  })

  test("rejects unknown arguments and missing values", () => {
    expect(() => readChangelogRange(["--since", "1"])).toThrow("unknown argument --since")
    expect(() => readChangelogRange(["--from"])).toThrow("--from needs a value")
    expect(() => readChangelogRange(["--to", "-h"])).toThrow("--to needs a value")
  })
})
