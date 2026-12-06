import { describe, expect, it } from "bun:test"
import { measureSubagentDetailAnchor } from "./subagent-detail-anchor"

describe("measureSubagentDetailAnchor", () => {
  it("centers horizontally on the badge and opens above it", () => {
    const button = {
      getBoundingClientRect: () => ({
        left: 990,
        top: 854,
        width: 147,
        height: 40,
        right: 1137,
        bottom: 894,
        x: 990,
        y: 854,
        toJSON: () => ({}),
      }),
    } as HTMLElement

    expect(measureSubagentDetailAnchor(button, 1000)).toEqual({
      leftPx: 990 + 147 / 2,
      bottomPx: 1000 - 854 + 8,
    })
  })
})
