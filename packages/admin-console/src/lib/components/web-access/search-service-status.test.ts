import { describe, expect, it } from "bun:test"
import { GATEWAY_SETUP_DOCS_URL } from "#lib/gateway-reachability.ts"
import {
  fetchSearchServiceHealth,
  SEARCH_HEALTH_PATH,
  SEARCH_SERVICE_SETUP_DOCS_URL,
  SEARCH_SERVICE_TROUBLESHOOTING_DOCS_URL,
  searchServiceAlertClass,
  searchServiceDotTone,
  searchServiceStatusView,
  type SearchHealth,
  type SearchHealthReport,
} from "./search-service-status"

const CHECKED_AT = "2026-12-13T10:00:00.000Z"
const EMPTY = { enabled: [], recentlyUnresponsive: [] }
const CATEGORIES = { general: { enabled: ["bing"], recentlyUnresponsive: [] }, news: EMPTY, it: EMPTY, science: EMPTY }

function report(status: SearchHealthReport["status"], reason: SearchHealthReport["reason"]): SearchHealth {
  return { status, checkedAt: CHECKED_AT, categories: CATEGORIES, reason }
}

function reply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
}

const fixedNow = () => new Date(CHECKED_AT)

describe("searchServiceStatusView", () => {
  it("reports a working search service without a setup link", () => {
    const view = searchServiceStatusView(report("ok", null))
    expect(view).toMatchObject({ tone: "success", label: "Working", docs: null })
    expect(view.headline).toBe("Web search is working.")
  })

  it("says web search will not work until the search service is deployed, and links to the deployment guide", () => {
    const view = searchServiceStatusView(report("not_configured", "not_configured"))
    expect(view.tone).toBe("error")
    expect(view.label).toBe("Not set up")
    expect(view.headline).toContain("will not work until the search service is deployed")
    expect(view.detail).toContain("SearXNG")
    expect(view.detail).toContain("GATEWAY_WEB_SEARCH_URL")
    expect(view.docs?.href).toBe(SEARCH_SERVICE_SETUP_DOCS_URL)
  })

  it("points an unreachable search service at the deployment guide", () => {
    for (const reason of ["unreachable", "client_unavailable"] as const) {
      const view = searchServiceStatusView(report("down", reason))
      expect(view).toMatchObject({ tone: "error", label: "Not working" })
      expect(view.detail).toContain("Page fetches are not affected.")
      expect(view.docs?.href).toBe(SEARCH_SERVICE_SETUP_DOCS_URL)
    }
  })

  it("points failing engines at troubleshooting rather than deployment", () => {
    for (const reason of ["no_general_engines", "general_engines_unresponsive"] as const) {
      expect(searchServiceStatusView(report("down", reason)).docs?.href).toBe(SEARCH_SERVICE_TROUBLESHOOTING_DOCS_URL)
    }
    const degraded = searchServiceStatusView(report("degraded", "some_engines_failing"))
    expect(degraded).toMatchObject({ tone: "warning", label: "Fewer sources" })
    expect(degraded.docs?.href).toBe(SEARCH_SERVICE_TROUBLESHOOTING_DOCS_URL)
  })

  it("treats a down report without a reason as needing deployment", () => {
    const view = searchServiceStatusView(report("down", null))
    expect(view.detail).toContain("The search service is down.")
    expect(view.docs?.href).toBe(SEARCH_SERVICE_SETUP_DOCS_URL)
  })

  it("says the status is unknown when the console cannot ask the gateway, and links to gateway set-up", () => {
    const view = searchServiceStatusView({ status: "unavailable", reason: "gateway_unreachable", checkedAt: CHECKED_AT })
    expect(view).toMatchObject({ tone: "warning", label: "Unknown" })
    expect(view.detail).toContain("gateway could not be reached")
    expect(view.docs?.href).toBe(GATEWAY_SETUP_DOCS_URL)
    expect(searchServiceStatusView({ status: "unavailable", reason: "request_failed", checkedAt: CHECKED_AT }).docs).toBeNull()
  })

  it("maps each tone to one alert class and status dot", () => {
    expect([searchServiceAlertClass("success"), searchServiceAlertClass("warning"), searchServiceAlertClass("error")]).toEqual([
      "alert-success",
      "alert-warning",
      "alert-error",
    ])
    expect([searchServiceDotTone("success"), searchServiceDotTone("warning"), searchServiceDotTone("error")]).toEqual([
      "green",
      "amber",
      "red",
    ])
  })
})

describe("fetchSearchServiceHealth", () => {
  it("asks the console health route and returns the validated report", async () => {
    const paths: string[] = []
    const health = await fetchSearchServiceHealth(async (path) => {
      paths.push(path)
      return reply({ data: report("not_configured", "not_configured") })
    }, fixedNow)
    expect(paths).toEqual([SEARCH_HEALTH_PATH])
    expect(health).toMatchObject({ status: "not_configured", reason: "not_configured" })
  })

  it("passes through the console's unavailable answer", async () => {
    const health = await fetchSearchServiceHealth(
      async () => reply({ data: { status: "unavailable", reason: "gateway_not_configured", checkedAt: CHECKED_AT } }),
      fixedNow,
    )
    expect(health).toEqual({ status: "unavailable", reason: "gateway_not_configured", checkedAt: CHECKED_AT })
  })

  it("answers request_failed for a refused, malformed or failed request", async () => {
    const failed = { status: "unavailable", reason: "request_failed", checkedAt: CHECKED_AT }
    expect(await fetchSearchServiceHealth(async () => reply({ error: "Forbidden" }, 403), fixedNow)).toEqual(failed)
    expect(await fetchSearchServiceHealth(async () => reply({ data: { status: "fine" } }), fixedNow)).toEqual(failed)
    expect(
      await fetchSearchServiceHealth(async () => new Response("not json", { status: 200 }), fixedNow),
    ).toEqual(failed)
    expect(
      await fetchSearchServiceHealth(async () => {
        throw new TypeError("network down")
      }, fixedNow),
    ).toEqual(failed)
  })

  it("refuses an unknown reason rather than showing an undefined message", async () => {
    const health = await fetchSearchServiceHealth(
      async () => reply({ data: { status: "down", checkedAt: CHECKED_AT, categories: CATEGORIES, reason: "made_up" } }),
      fixedNow,
    )
    expect(health).toMatchObject({ status: "unavailable", reason: "request_failed" })
  })
})
