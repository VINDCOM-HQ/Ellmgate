import { describe, expect, it } from "bun:test"
import { summariseWouldRefuse } from "./would-refuse"

describe("summariseWouldRefuse", () => {
  it("reports the distinct users per known reason and overall", () => {
    expect(
      summariseWouldRefuse(
        [
          { reason: "asserted", users: 4 },
          { reason: "no_proof", users: 2 },
        ],
        5,
        7,
      ),
    ).toEqual({
      windowDays: 7,
      users: 5,
      reasons: { noProof: 2, asserted: 4, attestationStale: 0, noMak: 0, machineProof: 0 },
    })
  })

  it("ignores reasons it does not know and never reports a negative count", () => {
    expect(
      summariseWouldRefuse(
        [
          { reason: "revoked", users: 9 },
          { reason: null, users: 3 },
          { reason: "no_mak", users: -1 },
        ],
        -2,
        7,
      ),
    ).toEqual({
      windowDays: 7,
      users: 0,
      reasons: { noProof: 0, asserted: 0, attestationStale: 0, noMak: 0, machineProof: 0 },
    })
  })
})
