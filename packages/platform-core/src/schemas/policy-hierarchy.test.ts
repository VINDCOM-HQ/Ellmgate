import { describe, expect, it } from "bun:test"
import z from "zod"
import vectors from "./policy-hierarchy.vectors.json"
import { PolicyHierarchy } from "./policy-hierarchy"

const Vectors = z.strictObject({
  order: z.array(z.string()),
  strictness: z.array(PolicyHierarchy.Action),
  vectors: z.array(z.strictObject({ name: z.string(), input: PolicyHierarchy.Input, expect: PolicyHierarchy.Outcome })),
})

describe("PolicyHierarchy", () => {
  const parsed = Vectors.parse(vectors)

  it("orders actions from allow to deny", () => {
    expect(parsed.strictness).toEqual([...PolicyHierarchy.ACTIONS])
  })

  for (const vector of parsed.vectors) {
    it(vector.name, () => {
      expect(PolicyHierarchy.resolve(vector.input)).toEqual(vector.expect)
    })
  }
})
