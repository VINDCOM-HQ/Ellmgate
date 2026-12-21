import { expect, test } from "bun:test"
import { GatewayHealthTimeout } from "../stack/launch"
import { withDeterministicSetup } from "./runner"
import { blocking, type Result } from "./results"

const base: Omit<Result, "verdict" | "failures"> = {
  caseId: "synthetic",
  title: "Fixture preparation",
  cell: "community",
  lane: "deterministic",
  provider: null,
  surface: "webui",
  rate: null,
  latencyMs: null,
  knownGap: null,
}

test("fixture startup failure stays blocking on a known-gap case and a later case runs", async () => {
  const executed: string[] = []
  const results: Result[] = []
  for (const caseId of ["unhealthy", "healthy"]) {
    const result = await withDeterministicSetup(
      { ...base, caseId, knownGap: caseId === "unhealthy" ? "a separate product gap" : null },
      async () => {
        if (caseId === "unhealthy") throw new GatewayHealthTimeout("private fixture diagnostic")
        return caseId
      },
      async (id) => {
        executed.push(id)
        return { failures: [], outcome: null }
      },
    )
    results.push(result)
  }
  expect(executed).toEqual(["healthy"])
  expect(results.map((result) => [result.caseId, result.verdict, blocking(result)])).toEqual([
    ["unhealthy", "fail", true],
    ["healthy", "pass", false],
  ])
  expect(results[0]?.failures).toEqual(["fixture setup failed: the gateway did not become healthy before the case ran"])
})

test("unexpected caller setup errors omit raw diagnostics", async () => {
  const result = await withDeterministicSetup(
    base,
    async () => {
      throw new Error("private fixture diagnostic")
    },
    async () => {
      throw new Error("unexpected execution")
    },
  )
  expect(result.verdict).toBe("fail")
  expect(result.failures.join(" ")).not.toContain("private fixture diagnostic")
})

test("execution and teardown exceptions propagate to the runner", async () => {
  await expect(
    withDeterministicSetup(
      base,
      async () => 1,
      async () => {
        throw new Error("licence restoration failed")
      },
    ),
  ).rejects.toThrow("licence restoration failed")
})
