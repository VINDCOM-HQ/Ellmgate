import { describe, expect, it } from "bun:test"
import { FOLLOW_SLACK_PX, isNearBottom } from "./scroll-follow"

describe("isNearBottom", () => {
  it("follows new output while the reader is at the end of the transcript", () => {
    expect(isNearBottom({ scrollTop: 600, scrollHeight: 1000, clientHeight: 400 })).toBe(true)
  })

  it("keeps following within a small slack so subpixel scrolling does not unpin", () => {
    expect(isNearBottom({ scrollTop: 600 - FOLLOW_SLACK_PX + 1, scrollHeight: 1000, clientHeight: 400 })).toBe(true)
  })

  it("stops following once the reader scrolls up to read earlier messages", () => {
    expect(isNearBottom({ scrollTop: 200, scrollHeight: 1000, clientHeight: 400 })).toBe(false)
  })

  it("treats a transcript shorter than the view as at the end", () => {
    expect(isNearBottom({ scrollTop: 0, scrollHeight: 300, clientHeight: 400 })).toBe(true)
  })
})
