import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const componentDir = dirname(fileURLToPath(import.meta.url))

const MUTATING_METHODS = ["POST", "PUT", "PATCH", "DELETE"]

function read(component: string): string {
  return readFileSync(join(componentDir, component), "utf8")
}

function isMutating(call: string): boolean {
  if (call.includes("method,")) return true
  return MUTATING_METHODS.some((method) => call.includes(`method: "${method}"`))
}

function callArguments(source: string, callee: string): string {
  const opening = source.indexOf(`${callee}(`) + callee.length + 1
  let depth = 1
  for (let index = opening; index < source.length; index += 1) {
    if (source[index] === "(") depth += 1
    if (source[index] === ")") depth -= 1
    if (depth === 0) return source.slice(opening, index)
  }
  return ""
}

function mutatingFetchCalls(source: string): string[] {
  return source
    .split("consoleFetch(")
    .slice(1)
    .map((tail) => tail.slice(0, tail.indexOf("})") + 2))
    .filter(isMutating)
}

const ANCHOR_TAG = /<a[\s>]/
const ANCHOR_TAGS = /<a[\s>]/g

function anchorIndex(source: string): number {
  return source.search(ANCHOR_TAG)
}

const section = read("McpPerUserOauthSection.svelte")
const detail = read("McpServerDetail.svelte")

describe("per-user OAuth UI regression locks", () => {
  it("sends every mutating request of the OAuth section through consoleFetch, which adds the CSRF token", () => {
    const calls = mutatingFetchCalls(section)
    expect(calls.length).toBeGreaterThanOrEqual(2)
    for (const call of calls) expect(call).not.toContain("x-csrf-token")
  })

  it("sends every mutating request of the server form through consoleFetch, which adds the CSRF token", () => {
    const calls = mutatingFetchCalls(detail)
    expect(calls.length).toBeGreaterThanOrEqual(2)
    for (const call of calls) expect(call).not.toContain("x-csrf-token")
  })

  it("removes an OAuth application through the DELETE endpoint", () => {
    expect(section).toContain("`/api/v1/mcp-oauth-clients/${client.id}`")
    expect(section).toContain('method: "DELETE"')
  })

  it("confirms the removal through the console's own dialog, never a browser modal", () => {
    expect(section).toContain("confirmDialog(buildMcpOauthClientRemovalConfirmation(client))")
    for (const modal of ["window.confirm", "window.alert", "window.prompt", "alert(", "confirm(", "prompt("]) {
      const offenders = [section, detail].filter((source) =>
        source
          .replace(/confirmDialog\(/g, "")
          .replace(/promptDialog\(/g, "")
          .includes(modal),
      )
      expect(offenders).toEqual([])
    }
  })

  it("asks one question in the application select, built from the shared option list", () => {
    expect(section).toContain("buildMcpOauthApplicationOptions")
    expect(section).toContain("{#each applicationOptions as option (option.value)}")
    expect(section).not.toContain('<option value=""')
    expect(section).not.toContain("Register automatically on save")
  })

  it("offers entering an application of your own inside the select, not on a button of its own", () => {
    expect(section).toContain("selectedMcpOauthApplicationValue(oauthClientId, manualVisible)")
    expect(section).not.toContain("Register an application by hand")
    expect(section).toContain("{#if manualVisible}")
    expect(section).toContain("summary.manualRegistrationNeeded")
  })

  it("never lets the manual sentinel be submitted as an OAuth application id", () => {
    expect(section).toContain("resolveMcpOauthApplicationChoice(value)")
    expect(section).toContain("onchange={(e) => chooseApplication(e.currentTarget.value)}")
    expect(section).not.toMatch(/oauthClientId\s*=\s*e\.currentTarget\.value/)
    expect(section).not.toMatch(/oauthClientId\s*=\s*MCP_OAUTH_MANUAL_CHOICE/)
    const assignments = [...section.matchAll(/oauthClientId = (.+)$/gm)].map((match) => match[1].trim())
    expect(assignments.length).toBeGreaterThanOrEqual(3)
    for (const assignment of assignments) {
      expect(assignment).toMatch(/^(?:\$bindable\(\),|choice\.oauthClientId|body\?\.data\?\.id \?\? null|null)$/)
    }
  })

  it("shows one status block at a time, so the linked application is never named twice over", () => {
    expect(section).toContain("const summaryVisible = $derived(!linkedClient || summary.authorisationServerUnusable)")
    expect(section).toContain("{#if summaryVisible}")
    expect(section).toContain("{#if linkedClient && registrationStatus}")
  })

  it("forces the manual fields open only while no application is linked", () => {
    expect(section).toContain("manualEntry || (!linkedClient && summary.manualRegistrationNeeded)")
  })

  it("takes the constant helper copy from the copy module rather than restating it inline", () => {
    expect(section).toContain("MCP_OAUTH_APPLICATION_HELP")
    expect(section).toContain("describeMcpOauthAutomaticRegistration")
  })

  it("renders the registration state of the linked application", () => {
    expect(section).toContain("describeMcpOauthClientRegistration")
    expect(section).toContain("registrationStatus.badgeClass")
    expect(section).toContain("registrationStatus.label")
    expect(section).toContain("registrationStatus.detail")
  })

  it("reports every removal outcome the API can return", () => {
    expect(section).toContain("readMcpOauthClientRemovalResult(response.status, body)")
    expect(callArguments(section, "describeMcpOauthClientRemovalOutcome")).toContain("linkedServerNames")
    expect(section).toContain("removalNotice")
  })

  it("renders the save-time deferred registration warning rather than dropping it", () => {
    expect(detail).toContain("resolveMcpServerSaveOutcome")
    expect(detail).toContain("{#if deferredRegistrationMessage}")
    expect(detail).toContain("{deferredRegistrationMessage}")
  })

  it("dresses console state in semantic tokens and shared component classes only", () => {
    const added = [...section.matchAll(/class="(?:\{)?([^"{]*)/g), ...detail.matchAll(/class="(?:\{)?([^"{]*)/g)].map(
      (match) => match[1],
    )
    for (const value of added) expect(value).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
  })

  it("keeps the OAuth section on shared alert, badge and token classes, never a palette shade", () => {
    expect(section).not.toMatch(/\b(?:text|bg|border)-(?:amber|red|green|emerald|blue|slate|gray|zinc)-\d{2,3}\b/)
    expect(section).toContain("alert-warning")
  })
})

describe("the provider's guide link — the one URL in this panel a third party wrote", () => {
  it("renders the link from the sanitised summary, never the raw field the API sent", () => {
    expect(section).toContain("{#if summary.providerGuide}")
    expect(section).toContain("href={summary.providerGuide.href}")
    expect(section).toContain("{summary.providerGuide.label}")
    expect(section).not.toContain("providerDocumentationUrl")
  })

  it("opens it in a new tab with the opener and the referrer withheld", () => {
    const anchor = section.slice(anchorIndex(section), section.indexOf("</a"))
    expect(anchor).toContain('target="_blank"')
    expect(anchor).toContain('rel="noopener noreferrer"')
  })

  it("never writes provider content into markup unescaped", () => {
    expect(section).not.toContain("{@html")
  })

  it("renders one anchor only, and only inside the guard that proves the URL parsed", () => {
    expect([...section.matchAll(ANCHOR_TAGS)]).toHaveLength(1)
    const guard = section.indexOf("{#if summary.providerGuide}")
    expect(guard).toBeGreaterThan(-1)
    expect(anchorIndex(section)).toBeGreaterThan(guard)
    expect(anchorIndex(section)).toBeLessThan(section.indexOf("{/if}", guard))
  })

  it("keeps the reason and the link on the one line, so the dead end never becomes a wall of text", () => {
    const detailStart = section.indexOf("{summary.detail}")
    const detailBlock = section.slice(detailStart, section.indexOf("</p>", detailStart))
    expect(detailBlock).toMatch(ANCHOR_TAG)
    expect(detailBlock).not.toContain("<p")
  })
})
