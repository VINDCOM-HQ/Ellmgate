import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import type { ZodType } from "zod"
import * as validators from "./engine-zod.js"
import { loadRecordedExchanges, loadRouteCatalog } from "./testing/index.js"

const PACKAGE_JSON = path.resolve(import.meta.dir, "..", "package.json")
const STREAMED = new Set(["streamAllEvents", "streamWorkspaceEvents", "attachTerminal"])

function responseValidator(operationId: string): ZodType | undefined {
  const name = `z${operationId.charAt(0).toUpperCase()}${operationId.slice(1)}Response`
  return new Map<string, ZodType>(Object.entries(validators)).get(name)
}

describe("generated engine validators", () => {
  it("are published as the sdk engine-zod entry", () => {
    const manifest: { exports: Record<string, string> } = JSON.parse(readFileSync(PACKAGE_JSON, "utf8"))
    expect(manifest.exports["./engine-zod"]).toBe("./src/engine-zod.ts")
  })

  it("exist for every catalogued operation that answers with a body", () => {
    const exchanges = loadRecordedExchanges()
    const withBody = new Set(
      exchanges
        .filter((exchange) => exchange.response.status < 300 && exchange.response.body !== undefined)
        .map((exchange) => exchange.operationId),
    )
    const catalogued = new Set(loadRouteCatalog().map((route) => route.operationId))
    const missing = [...withBody].filter(
      (operationId) => catalogued.has(operationId) && !responseValidator(operationId),
    )
    expect(missing).toEqual([])
  })

  it("accept every recorded success reply", () => {
    const failures = loadRecordedExchanges()
      .filter((exchange) => exchange.response.status < 300 && exchange.response.body !== undefined)
      .filter((exchange) => !STREAMED.has(exchange.operationId))
      .filter((exchange) => responseValidator(exchange.operationId)?.safeParse(exchange.response.body).success !== true)
      .map((exchange) => exchange.name)
    expect(failures).toEqual([])
  })

  it("type every engine event frame", () => {
    const frame = {
      event: "session.turn.finished",
      workspace: "/home/dev/projects/atlas",
      data: { sessionId: "sn_01jcz8k3m5n6p7q8r9s0t00001" },
    }
    expect(validators.zEventFrame.safeParse(frame).success).toBe(true)
    expect(validators.zEventFrame.safeParse({ ...frame, event: "session.unknown" }).success).toBe(false)
  })
})
