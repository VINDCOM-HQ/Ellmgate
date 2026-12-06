import { describe, expect, test } from "bun:test"
import { pickPaneKeysToDrop, splitPaneKey } from "./pane-keys"

describe("session key parts", () => {
  test("splits directory and session", () => {
    expect(splitPaneKey("ZGly/ses_1")).toEqual({ dir: "ZGly", session: "ses_1" })
    expect(splitPaneKey("ZGly")).toEqual({ dir: "ZGly" })
    expect(splitPaneKey("ZGly/")).toEqual({ dir: "ZGly" })
    expect(splitPaneKey("/ses")).toBeUndefined()
  })
})

describe("pruneSessionKeys ordering", () => {
  test("drops the oldest keys first and keeps ties in discovery order", () => {
    const drop = pickPaneKeysToDrop({
      keep: "k1",
      max: 2,
      used: new Map([["k2", 5]]),
      view: ["k1", "k2", "k3"],
      tabs: ["k4"],
    })
    expect(drop).toEqual(["k3", "k4"])
  })
})
