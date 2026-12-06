import { describe, expect, it } from "bun:test"
import { readdirSync } from "node:fs"
import path from "node:path"
import { z } from "zod"
import { FIXTURES_DIR, OUTPUT_PATH, generate, readDocument } from "../../scripts/gateway-api-zod"
import * as Schemas from "./schemas.gen"
import { TURN_TERMINAL_EVENTS, TurnFrame, decodeTurnFrame, isTurnNoticeEvent } from "./turn-events"

function isSchema(value: unknown): value is z.ZodType {
  return value instanceof z.ZodType
}

const SCHEMAS: Record<string, z.ZodType> = Object.fromEntries(
  Object.entries(Schemas).flatMap(([name, value]) => (isSchema(value) ? [[name, value]] : [])),
)

async function fixtures(): Promise<Array<{ name: string; value: unknown }>> {
  const names = readdirSync(FIXTURES_DIR)
    .filter((name) => name.endsWith(".json"))
    .sort()
  return Promise.all(
    names.map(async (name) => ({ name, value: JSON.parse(await Bun.file(path.join(FIXTURES_DIR, name)).text()) })),
  )
}

describe("generated gateway API schemas", () => {
  it("match the frozen gateway OpenAPI document", async () => {
    const expected = await generate(await readDocument())
    expect(await Bun.file(OUTPUT_PATH).text()).toBe(expected)
  })

  it("accept every gateway contract fixture", async () => {
    const all = await fixtures()
    expect(all.length).toBeGreaterThan(0)
    for (const { name, value } of all) {
      const schema = SCHEMAS[name.split(".")[0] ?? ""]
      expect(schema, name).toBeDefined()
      const parsed = schema?.safeParse(value)
      expect(parsed?.success, `${name}: ${JSON.stringify(parsed?.error?.issues)}`).toBe(true)
    }
  })

  it("list every turn event name exactly once", () => {
    const names = Schemas.TurnEvent.options.map((option) => option.shape.event.value)
    expect([...names].sort()).toEqual([...Schemas.TURN_EVENT_NAMES].sort())
  })
})

describe("decodeTurnFrame", () => {
  it("decodes a named frame into the tagged event", () => {
    expect(decodeTurnFrame({ event: "turn.text.appended", data: '{"content":"hi"}' })).toEqual({
      ok: true,
      event: { event: "turn.text.appended", data: { content: "hi" } },
    })
  })

  it("refuses unknown events, malformed JSON and payloads outside the schema", () => {
    expect(decodeTurnFrame({ event: "message", data: "{}" })).toEqual({ ok: false, reason: "unknown_event" })
    expect(decodeTurnFrame({ event: "turn.text.appended", data: "{" })).toEqual({ ok: false, reason: "invalid_data" })
    expect(decodeTurnFrame({ event: "turn.text.appended", data: '{"content":1}' })).toEqual({
      ok: false,
      reason: "invalid_data",
    })
    expect(decodeTurnFrame({ event: "turn.finished", data: "{}" })).toEqual({ ok: false, reason: "invalid_data" })
    expect(decodeTurnFrame({ event: "done", data: "{}" })).toEqual({ ok: false, reason: "unknown_event" })
    expect(decodeTurnFrame({ event: "error", data: "{}" })).toEqual({ ok: false, reason: "unknown_event" })
    expect(decodeTurnFrame({ event: "delta", data: '{"content":"x"}' })).toEqual({ ok: false, reason: "unknown_event" })
  })

  it("names the finished and failed events as the terminal events", () => {
    expect([...TURN_TERMINAL_EVENTS]).toEqual(["turn.finished", "turn.failed"])
  })

  it("refuses a frame that carries a field outside the contract", () => {
    expect(decodeTurnFrame({ event: "turn.text.appended", data: '{"content":"x","added":1}' })).toEqual({
      ok: false,
      reason: "invalid_data",
    })
  })

  it("reads every turn event fixture", async () => {
    for (const { name, value } of await fixtures()) {
      if (!name.startsWith("TurnEvent.")) continue
      const frame = TurnFrame.parse({
        event: (value as { event: string }).event,
        data: JSON.stringify((value as { data: unknown }).data),
      })
      expect(decodeTurnFrame(frame).ok, name).toBe(true)
    }
  })

  it("skips a notice it cannot read instead of failing the turn", () => {
    expect(decodeTurnFrame({ event: "turn.quota.warned", data: '{"anything":1}' })).toEqual({
      ok: false,
      reason: "skipped_notice",
    })
    expect(decodeTurnFrame({ event: "turn.budget.warned", data: '{"scope":"project"}' })).toEqual({
      ok: false,
      reason: "skipped_notice",
    })
    expect(decodeTurnFrame({ event: "turn.budget.warned", data: "{" })).toEqual({ ok: false, reason: "skipped_notice" })
    expect(decodeTurnFrame({ event: "turn.budget.failed", data: "{}" })).toEqual({ ok: false, reason: "unknown_event" })
    expect(decodeTurnFrame({ event: "turn.failed", data: "{}" })).toEqual({ ok: false, reason: "invalid_data" })
  })

  it("decodes a budget warning", () => {
    expect(
      decodeTurnFrame({
        event: "turn.budget.warned",
        data: '{"scope":"tenant","period":"monthly","limit":"cost","periodStart":"2026-11-01T00:00:00.000Z"}',
      }),
    ).toEqual({
      ok: true,
      event: {
        event: "turn.budget.warned",
        data: { scope: "tenant", period: "monthly", limit: "cost", periodStart: "2026-11-01T00:00:00.000Z" },
      },
    })
  })

  it("names notices by the contract suffix, never a failure or a terminal event", () => {
    expect(Schemas.TURN_NOTICE_SUFFIX).toBe(".warned")
    expect(isTurnNoticeEvent("turn.budget.warned")).toBe(true)
    expect(isTurnNoticeEvent("session.retention.warned")).toBe(true)
    for (const name of [
      "turn.failed",
      "turn.budget.failed",
      "turn.finished",
      "warned",
      ".warned",
      "turn..warned",
      "turn.budget.warned.failed",
      "TURN.BUDGET.WARNED",
    ]) {
      expect(isTurnNoticeEvent(name), name).toBe(false)
    }
    expect(Schemas.TURN_EVENT_NAMES.filter((name) => isTurnNoticeEvent(name))).toEqual(["turn.budget.warned"])
  })
})
