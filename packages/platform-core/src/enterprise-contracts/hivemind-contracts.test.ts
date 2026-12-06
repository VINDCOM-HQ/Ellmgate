import { describe, expect, it } from "bun:test"

const TYPE_ONLY_CONTRACTS = [
  "./hivemind",
  "./hivemind-knowledge",
  "./hivemind-courier",
  "./hivemind-console-server",
  "./hivemind-console",
]

describe("HiveMind enterprise contracts", () => {
  for (const contract of TYPE_ONLY_CONTRACTS) {
    it(`${contract} ships types only, with no runtime values in the Community tree`, async () => {
      const mod: Record<string, unknown> = await import(contract)
      expect(Object.keys(mod)).toEqual([])
    })
  }
})
