import { describe, expect, test } from "bun:test"
import { GatewayRecordsApi } from "@vindcom/platform-core/internal-api/gateway-records"
import sharedDetails from "../../../../../gateway/tests/fixtures/web-access-event-details.json"
import {
  activityFilterString,
  activityQueryString,
  detailLabel,
  formatCounts,
  formatTotal,
  healthBadge,
  healthLabel,
  hostLabel,
  kindLabel,
  outcomeBadge,
  outcomeLabel,
} from "./web-access-display"

describe("web access activity display", () => {
  test("labels each event kind in plain language", () => {
    expect(kindLabel("search")).toBe("Search")
    expect(kindLabel("fetch")).toBe("Page fetch")
    expect(kindLabel("shell_egress")).toBe("Shell egress")
    expect(kindLabel("mcp")).toBe("MCP tool")
  })

  test("marks blocked red, would-block amber and allowed green", () => {
    expect(outcomeBadge("blocked")).toBe("badge-red")
    expect(outcomeBadge("would_block")).toBe("badge-amber")
    expect(outcomeBadge("allowed")).toBe("badge-green")
    expect(outcomeLabel("would_block")).toBe("Would block")
  })

  test("falls back to a neutral badge for an unknown outcome", () => {
    expect(outcomeBadge("mystery")).toBe("badge-gray")
    expect(outcomeLabel("mystery")).toBe("mystery")
  })

  test("summarises shown and withheld counts", () => {
    expect(formatCounts(8, 2)).toBe("8 shown, 2 withheld")
    expect(formatCounts(5, 0)).toBe("5 shown")
    expect(formatCounts(null, null)).toBe("")
  })

  test("describes observe-mode search results as would have been withheld", () => {
    expect(formatCounts(8, 3, "would_block")).toBe("8 shown, would have withheld 3")
    expect(formatCounts(8, 0, "would_block")).toBe("8 shown")
    expect(formatCounts(8, 3, "allowed")).toBe("8 shown, 3 withheld")
  })

  const own = (detail: GatewayRecordsApi.WebAccessDetail | null, categoryId: string | null = null) => ({
    detail,
    categoryId,
    clientReported: false,
  })
  const reported = (detail: GatewayRecordsApi.WebAccessDetail | null, categoryId: string | null = null) => ({
    detail,
    categoryId,
    clientReported: true,
  })

  test("labels events the user's device reported to the gateway", () => {
    expect(detailLabel(reported(null))).toBe("Reported by the user's device")
    expect(detailLabel(own("policy"))).toBe("Domain policy")
    expect(detailLabel(own(null))).toBe("")
  })

  test("labels category, threat feed and device-reported reasons", () => {
    expect(detailLabel(own("category", "adult"))).toBe("Category: Adult content")
    expect(detailLabel(own("category", "piracy"))).toBe("Category: Piracy and torrents")
    expect(detailLabel(own("category", "unknown-id"))).toBe("Category: unknown-id")
    expect(detailLabel(own("threat_feed"))).toBe("Threat feed")
    expect(detailLabel(reported("policy"))).toBe("Reported by the user's device: Domain policy")
    expect(detailLabel(reported("category", "professional-networking"))).toBe(
      "Reported by the user's device: Category: Professional networking",
    )
    expect(detailLabel(reported("threat_feed"))).toBe("Reported by the user's device: Threat feed")
    expect(detailLabel(reported("categories_unavailable"))).toBe(
      "Reported by the user's device: Category list unavailable",
    )
    expect(detailLabel(reported("threat_feed_unavailable"))).toBe(
      "Reported by the user's device: Threat feed unavailable",
    )
    expect(detailLabel(reported("unrecognised_host"))).toBe(
      "Reported by the user's device: Host name could not be checked",
    )
  })

  test("labels every detail the gateway emits, on its own and as device-reported", () => {
    const details = GatewayRecordsApi.WebAccessDetail.array().parse(sharedDetails.details)
    expect(details).toEqual([...GatewayRecordsApi.WEB_ACCESS_DETAILS])
    for (const detail of details) {
      const categoryId = detail === "category" ? "adult" : null
      const label = detailLabel(own(detail, categoryId))
      expect(label).not.toBe("")
      expect(label).not.toBe(detail)
      expect(label).not.toMatch(/_/)
      expect(detailLabel(reported(detail, categoryId))).toBe(`Reported by the user's device: ${label}`)
    }
    for (const detail of sharedDetails.clientDetails) {
      expect(details).toContain(GatewayRecordsApi.WebAccessDetail.parse(detail))
    }
  })

  test("uses plain wording for gateway refusals and failures", () => {
    expect(detailLabel(own("observe_mode"))).toBe("Observe mode, not enforced")
    expect(detailLabel(own("fetch_failed"))).toBe("Page could not be fetched")
    expect(detailLabel(own("dlp"))).toBe("Sensitive data check")
    expect(detailLabel(own("secret_detected"))).toBe("Contained a credential or secret")
    expect(detailLabel(own("too_many_urls"))).toBe("Too many web addresses to check")
    expect(detailLabel(reported("unparseable_url"))).toBe(
      "Reported by the user's device: Web address could not be read",
    )
  })

  test("shows a hostless block as not recorded, and a search without a host as blank", () => {
    expect(hostLabel(null, "fetch")).toBe("Not recorded")
    expect(hostLabel(null, "shell_egress")).toBe("Not recorded")
    expect(hostLabel(null, "search")).toBe("")
    expect(hostLabel("docs.example.com", "fetch")).toBe("docs.example.com")
  })

  test("shows a capped total as a lower bound", () => {
    expect(formatTotal(10_000, true)).toBe("10,000+")
    expect(formatTotal(42, false)).toBe("42")
  })

  test("maps index health to a status pill", () => {
    expect(healthBadge("ok")).toBe("badge-green")
    expect(healthBadge("degraded")).toBe("badge-amber")
    expect(healthBadge("down")).toBe("badge-red")
    expect(healthLabel("unavailable")).toBe("Unknown")
  })

  test("builds the activity query with only the filters that are set", () => {
    expect(activityQueryString({ kind: "", outcome: "blocked", cursor: "abc", limit: 25 })).toBe(
      "outcome=blocked&cursor=abc&limit=25",
    )
    expect(activityQueryString({ kind: "fetch", outcome: "", cursor: null, limit: 25 })).toBe("kind=fetch&limit=25")
    expect(activityFilterString({ kind: "", outcome: "" })).toBe("")
  })
})
