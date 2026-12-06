import { describe, expect, it } from "bun:test"
import { THREAT_FEED_ERROR_CODES } from "@vindcom/platform-core/enterprise-contracts/web-threat-feeds"
import {
  EMPTY_FEED_FORM,
  threatFeedErrorText,
  activeSummary,
  canSubmitFeed,
  feedFormFrom,
  feedRequestBody,
  formatLabel,
  pendingSummary,
  refreshLabel,
  statusBadge,
  statusLabel,
  type ThreatFeedItem,
} from "./threat-feed-view"

const feed: ThreatFeedItem = {
  id: "f1",
  name: "Phishing",
  url: "https://feed.example/list.txt",
  format: "domains",
  enabled: true,
  autoActivate: false,
  refreshMinutes: 1440,
  lastFetchedAt: null,
  lastStatus: "ok",
  lastErrorCode: null,
  lastInvalidLines: 3,
  active: { sha256: "a".repeat(64), entryCount: 1200, activatedAt: null },
  pending: {
    sha256: "b".repeat(64),
    entryCount: 1250,
    diff: { added: 60, removed: 10, addedSample: [], removedSample: [], invalidLines: 3, safetyNetSkipped: 1 },
  },
}

describe("threat feed view helpers", () => {
  it("labels status with a matching badge", () => {
    expect(statusLabel("error")).toBe("Fetch failed")
    expect(statusBadge("error")).toBe("badge-red")
    expect(statusBadge("ok")).toBe("badge-green")
    expect(statusLabel("never")).toBe("Not fetched yet")
  })

  it("summarises a pending update with counts only", () => {
    expect(pendingSummary(feed)).toBe(
      "1,250 domains waiting for review, 60 added, 10 removed, 3 unreadable lines skipped, 1 safety net domains ignored",
    )
    expect(pendingSummary({ ...feed, pending: null })).toBe("")
  })

  it("summarises the active pack", () => {
    expect(activeSummary(null, [feed])).toContain("No threat feed is active")
    expect(
      activeSummary({ sha256: "c".repeat(64), entryCount: 1200, updatedAt: "2026-09-28T00:00:00.000Z" }, [feed]),
    ).toBe("Blocking 1,200 domains from 1 feed.")
  })

  it("labels refresh intervals and formats", () => {
    expect(refreshLabel(60)).toBe("Every hour")
    expect(refreshLabel(90)).toBe("Every 90 minutes")
    expect(formatLabel("hosts")).toBe("Hosts file")
  })

  it("builds form state and request bodies without mutating", () => {
    const form = feedFormFrom(feed)
    expect(form).toEqual({
      name: "Phishing",
      url: "https://feed.example/list.txt",
      format: "domains",
      refreshMinutes: 1440,
      autoActivate: false,
      enabled: true,
    })
    const padded = { ...form, name: "  Phishing ", url: " https://feed.example/list.txt " }
    expect(feedRequestBody(padded)).toEqual(form)
    expect(padded.name).toBe("  Phishing ")
  })

  it("only allows submitting a named https feed", () => {
    expect(canSubmitFeed(EMPTY_FEED_FORM)).toBe(false)
    expect(canSubmitFeed({ ...EMPTY_FEED_FORM, name: "x", url: "http://feed.example" })).toBe(false)
    expect(canSubmitFeed({ ...EMPTY_FEED_FORM, name: "x", url: "https://feed.example" })).toBe(true)
  })
})

describe("threatFeedErrorText", () => {
  it("has fixed text for every stored error code", () => {
    for (const code of THREAT_FEED_ERROR_CODES) {
      expect(threatFeedErrorText(code).length).toBeGreaterThan(0)
    }
    expect(threatFeedErrorText("blocked_address")).toContain("private")
  })
})
