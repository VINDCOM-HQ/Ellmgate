import { describe, expect, it } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../../test-support/svelte-ssr.ts"
import { SEARCH_SERVICE_SETUP_DOCS_URL, type SearchHealth } from "./search-service-status"
import { DEFAULT_POLICY_FORM } from "./web-search-policy-form"

registerSvelteSsr()

const { default: SearchServiceStatus } = await import("./SearchServiceStatus.svelte")
const { default: WebSearchRulesSection } = await import("./WebSearchRulesSection.svelte")
const { default: WebSearchPrivacySection } = await import("./WebSearchPrivacySection.svelte")

const CHECKED_AT = "2026-12-13T10:00:00.000Z"
const EMPTY = { enabled: [], recentlyUnresponsive: [] }
const CATEGORIES = { general: EMPTY, news: EMPTY, it: EMPTY, science: EMPTY }
const noop = () => {}

function banner(health: SearchHealth | null): string {
  return render(SearchServiceStatus, { props: { health, loading: false, onrefresh: noop, ondetails: noop } }).body
}

describe("search service status banner", () => {
  it("tells people web search needs the search service and links to the deployment guide", () => {
    const body = banner({ status: "not_configured", checkedAt: CHECKED_AT, categories: CATEGORIES, reason: "not_configured" })
    expect(body).toContain("Web search will not work until the search service is deployed.")
    expect(body).toContain("SearXNG")
    expect(body).toContain(`href="${SEARCH_SERVICE_SETUP_DOCS_URL}"`)
    expect(body).toContain('rel="noopener noreferrer"')
    expect(body).toContain("alert-error")
    expect(body).toContain('role="status"')
  })

  it("keeps a working service to one quiet line with no setup link", () => {
    const body = banner({ status: "ok", checkedAt: CHECKED_AT, categories: CATEGORIES, reason: null })
    expect(body).toContain("Web search is working.")
    expect(body).toContain("Ellmgate search index")
    expect(body).toContain("alert-success")
    expect(body).not.toContain(SEARCH_SERVICE_SETUP_DOCS_URL)
  })

  it("says it is checking before the first answer arrives", () => {
    const body = banner(null)
    expect(body).toContain("Checking the search service")
    expect(body).toContain('aria-busy="true"')
  })
})

describe("policy sections", () => {
  it("warns while observe only is on", () => {
    const observing = { ...DEFAULT_POLICY_FORM, enforcement: "observe" as const }
    expect(render(WebSearchRulesSection, { props: { config: observing, onchange: noop } }).body).toContain(
      'data-testid="observe-mode-warning"',
    )
    expect(render(WebSearchRulesSection, { props: { config: DEFAULT_POLICY_FORM, onchange: noop } }).body).not.toContain(
      'data-testid="observe-mode-warning"',
    )
  })

  it("hides the mode and enforcement choices while the policy is off", () => {
    const body = render(WebSearchRulesSection, { props: { config: { ...DEFAULT_POLICY_FORM, enabled: false }, onchange: noop } }).body
    expect(body).toContain("No domain filtering applies")
    expect(body).not.toContain("Filtering mode")
  })

  it("keeps the local services risk in a closed disclosure", () => {
    const body = render(WebSearchPrivacySection, { props: { config: DEFAULT_POLICY_FORM, onchange: noop } }).body
    expect(body).toContain('data-testid="local-services-risk"')
    expect(body).not.toMatch(/<details[^>]*\bopen\b/)
  })
})
