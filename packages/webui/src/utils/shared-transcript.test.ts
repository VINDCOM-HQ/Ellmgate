import { describe, expect, it } from "bun:test"
import {
  SHARED_TRANSCRIPT_PAGE_CAP,
  canLoadOlder,
  firstTranscript,
  stoppedAtCap,
  withOlderPage,
  type SharedTranscript,
} from "./shared-transcript"

const message = (content: string) => ({ role: "user", content, createdAt: "2026-10-01T00:00:00Z" })

describe("shared transcript paging", () => {
  it("opens on the newest page and puts each older page before it", () => {
    const first = firstTranscript({ data: [message("c"), message("d")], nextCursor: "older" })
    expect(canLoadOlder(first)).toBe(true)
    const both = withOlderPage(first, { data: [message("a"), message("b")], nextCursor: null })
    expect(both.messages.map((entry) => entry.content)).toEqual(["a", "b", "c", "d"])
    expect(canLoadOlder(both)).toBe(false)
    expect(stoppedAtCap(both)).toBe(false)
  })

  it("stops at the page cap and says so instead of truncating silently", () => {
    const capped = Array.from({ length: SHARED_TRANSCRIPT_PAGE_CAP - 1 }).reduce<SharedTranscript>(
      (transcript) => withOlderPage(transcript, { data: [message("x")], nextCursor: "more" }),
      firstTranscript({ data: [message("y")], nextCursor: "more" }),
    )
    expect(capped.pages).toBe(SHARED_TRANSCRIPT_PAGE_CAP)
    expect(canLoadOlder(capped)).toBe(false)
    expect(stoppedAtCap(capped)).toBe(true)
  })
})
