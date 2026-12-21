import { describe, expect, it } from "bun:test"
import z from "zod"
import { ManagedConfigV2 } from "./managed-config-v2"

const FIXTURES = new URL("../../../engine-config-rs/fixtures/", import.meta.url)

const ParityFile = z.strictObject({
  builtInAgents: z.array(z.string()),
  cases: z.array(
    z.strictObject({ name: z.string(), disabledNativeAgents: z.array(z.string()), accepted: z.boolean() }),
  ),
})

async function readFixture(name: string): Promise<unknown> {
  return JSON.parse(await Bun.file(new URL(name, FIXTURES)).text())
}

describe("built-in agents in the managed config contract", () => {
  it("lists the eleven engine built-ins and the hidden system agents, as the engine does", async () => {
    const parity = ParityFile.parse(await readFixture("built-in-agents.parity.json"))
    expect(ManagedConfigV2.BuiltInAgents.map((name): string => name)).toEqual(parity.builtInAgents)
  })

  it("accepts or refuses every shared switch-off case as the engine does", async () => {
    const parity = ParityFile.parse(await readFixture("built-in-agents.parity.json"))
    const base = z.record(z.string(), z.unknown()).parse(await readFixture("managed-config.v2.json"))
    const misses = parity.cases.flatMap((testCase) => {
      const result = ManagedConfigV2.parse({ ...base, disabledNativeAgents: testCase.disabledNativeAgents })
      return result.success === testCase.accepted ? [] : [`${testCase.name}: ${JSON.stringify(result)}`]
    })
    expect(misses).toEqual([])
  })
})
