import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { parseEngineListenUrl } from "./engine-readiness.js"

const Announce = z.object({
  announce: z.object({
    valid: z.array(z.object({ line: z.string(), port: z.number().int() })).min(1),
    invalid: z.array(z.string()).min(1),
  }),
})

const CONTRACT = Announce.parse(
  JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "contract", "engine-launch.contract.json"), "utf8")),
)

describe("parseEngineListenUrl", () => {
  it("reads every published announce line as the loopback url", () => {
    for (const { line, port } of CONTRACT.announce.valid) {
      const tls = line.startsWith("ellmgate engine listening on https://")
      const url = `${tls ? "https" : "http"}://127.0.0.1:${port}`
      expect(parseEngineListenUrl(line, true)).toBe(url)
      expect(parseEngineListenUrl(line)).toBe(tls ? url : undefined)
    }
  })

  it("refuses every line the launch contract refuses", () => {
    for (const line of CONTRACT.announce.invalid) expect(parseEngineListenUrl(line, true)).toBeUndefined()
  })

  it("refuses trailing text, other hosts and log lines", () => {
    expect(parseEngineListenUrl("ellmgate engine listening on http://127.0.0.1:5123 (standalone)")).toBeUndefined()
    expect(parseEngineListenUrl("ellmgate engine listening on https://127.0.0.1:5123 extra", true)).toBeUndefined()
    expect(parseEngineListenUrl("ellmgate engine listening on http://localhost:5123")).toBeUndefined()
    expect(parseEngineListenUrl("INFO ellmgate engine starting")).toBeUndefined()
    expect(parseEngineListenUrl("")).toBeUndefined()
  })
})
