import { describe, expect, it } from "bun:test"
import type { AgentAuditBatchPayload } from "@vindcom/platform-core/enterprise-contracts/audit-upstream-batch"
import {
  buildSequenceRows,
  sequenceFindings,
  SEQUENCE_GAP_ACTION,
  SEQUENCE_REGRESSED_ACTION,
  SEQUENCE_REUSED_ACTION,
} from "./agent-audit-sequences"

const OCCURRED = "2026-12-05T01:02:03.000Z"

function batch(sequences: readonly number[], eventId = 2001): AgentAuditBatchPayload {
  return {
    deviceId: "device-1",
    agentType: "desktop",
    events: sequences.map((sequence) => ({
      sequence,
      event: { eventId, timestamp: OCCURRED, category: "tool_call", action: "denied", machine: {}, details: {} },
    })),
  }
}

describe("sequenceFindings", () => {
  it("finds nothing for the first batch of a device or the next sequences", () => {
    expect(sequenceFindings({ previousMax: null, stored: [] }, batch([0, 1, 2]))).toEqual({
      gaps: [],
      reused: [],
      regressed: [],
    })
    expect(sequenceFindings({ previousMax: 2, stored: [] }, batch([3, 4]))).toEqual({
      gaps: [],
      reused: [],
      regressed: [],
    })
  })

  it("finds a gap after the last stored sequence and inside the batch", () => {
    expect(sequenceFindings({ previousMax: 2, stored: [] }, batch([5, 6, 9])).gaps).toEqual([
      { from: 3, to: 4 },
      { from: 7, to: 8 },
    ])
  })

  it("treats a resent identical event as a retry, not a reuse", () => {
    const history = { previousMax: 4, stored: [{ sequence: 4, eventId: 2001, occurredAt: OCCURRED }] }
    expect(sequenceFindings(history, batch([4]))).toEqual({ gaps: [], reused: [], regressed: [] })
  })

  it("finds a sequence reused for a different event, as after a deleted or rolled back queue", () => {
    const history = { previousMax: 9, stored: [{ sequence: 4, eventId: 2000, occurredAt: OCCURRED }] }
    expect(sequenceFindings(history, batch([4])).reused).toEqual([4])
    const older = { previousMax: 9, stored: [{ sequence: 4, eventId: 2001, occurredAt: "2026-12-04T00:00:00.000Z" }] }
    expect(sequenceFindings(older, batch([4])).reused).toEqual([4])
  })

  it("finds fresh sequences below the highest stored one as a regression, never stored or retried ones", () => {
    const history = { previousMax: 9, stored: [{ sequence: 4, eventId: 2001, occurredAt: OCCURRED }] }
    expect(sequenceFindings(history, batch([2, 4, 9, 10])).regressed).toEqual([2])
    expect(sequenceFindings({ previousMax: null, stored: [] }, batch([2, 1])).regressed).toEqual([])
    expect(sequenceFindings({ previousMax: 9, stored: [] }, batch([10, 11])).regressed).toEqual([])
  })
})

describe("buildSequenceRows", () => {
  it("records each gap and the reused sequences under the token actor", () => {
    const rows = buildSequenceRows(
      { tenantId: "t", actorId: "a", actorEmail: "person@example.com" },
      batch([7]),
      { gaps: [{ from: 3, to: 6 }], reused: [1, 2], regressed: [] },
      new Date(0),
    )
    expect(rows.map((row) => row.action)).toEqual([SEQUENCE_GAP_ACTION, SEQUENCE_REUSED_ACTION])
    expect(rows[0]?.details).toEqual({ deviceId: "device-1", agentType: "desktop", firstSequence: 3, lastSequence: 6 })
    expect(rows[1]?.details).toEqual({ deviceId: "device-1", agentType: "desktop", sequences: [1, 2] })
    expect(rows.every((row) => row.resource === "agent_audit" && row.actorId === "a")).toBe(true)
  })

  it("records regressed sequences as one row", () => {
    const rows = buildSequenceRows({ tenantId: "t", actorId: "a" }, batch([2]), {
      gaps: [],
      reused: [],
      regressed: [2, 3],
    })
    expect(rows.map((row) => row.action)).toEqual([SEQUENCE_REGRESSED_ACTION])
    expect(rows[0]?.details).toEqual({ deviceId: "device-1", agentType: "desktop", sequences: [2, 3] })
  })

  it("adds no row when nothing was found", () => {
    expect(
      buildSequenceRows({ tenantId: "t", actorId: "a" }, batch([0]), { gaps: [], reused: [], regressed: [] }),
    ).toEqual([])
  })
})
