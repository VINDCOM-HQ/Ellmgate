import { beforeEach, describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { featureAccessMessage } from "@vindcom/platform-core/schemas/license-access"
import { registerSvelteSsr } from "../../test-support/svelte-ssr.ts"
import { ENTERPRISE_EDITION_MESSAGE, LICENSE_REQUIRED_CODE } from "#lib/enterprise-ui/edition-copy.ts"

type PageError = { message: string; code?: string; requirement?: string; access?: string; requestId?: string }

const page: {
  status: number
  error: PageError | null
  data: { authenticated?: boolean }
  url: URL
} = { status: 500, error: null, data: { authenticated: true }, url: new URL("http://localhost/") }

mock.module("$app/state", () => ({ page }))

registerSvelteSsr()

const { default: ErrorPage } = await import("./+error.svelte")

function decode(html: string): string {
  return html.replaceAll("&amp;", "&").replaceAll("&#39;", "'").replaceAll("&quot;", '"')
}

beforeEach(() => {
  page.status = 500
  page.error = null
  page.data = { authenticated: true }
  page.url = new URL("http://localhost/")
})

describe("+error.svelte Enterprise refusals", () => {
  it("renders the Enterprise edition card for license_required", () => {
    page.status = 403
    page.error = { message: ENTERPRISE_EDITION_MESSAGE, code: LICENSE_REQUIRED_CODE, requirement: "edition" }
    const body = decode(render(ErrorPage).body)
    expect(body).toContain('data-variant="edition"')
    expect(body).toContain(ENTERPRISE_EDITION_MESSAGE)
    expect(body).not.toContain("Try again")
  })

  it("renders the licence card for the licence 403", () => {
    page.status = 403
    page.error = {
      message: featureAccessMessage("needs_enterprise") ?? "",
      code: LICENSE_REQUIRED_CODE,
      requirement: "feature",
      access: "needs_enterprise",
    }
    const body = decode(render(ErrorPage).body)
    expect(body).toContain('data-variant="licence"')
    expect(body).toContain("Activate Enterprise")
  })

  it("keeps the default error page with its support reference for other errors", () => {
    page.status = 500
    page.error = { message: "An unexpected error occurred", requestId: "req-123" }
    const body = render(ErrorPage).body
    expect(body).toContain("Try again")
    expect(body).toContain('data-testid="error-request-id"')
    expect(body).toContain("req-123")
    expect(body).not.toContain('data-testid="enterprise-required"')
  })
})

describe("+error.svelte not-found state", () => {
  const PROBE = "zz-probe-<b>owned</b>"

  function notFound(authenticated: boolean): { body: string; head: string } {
    page.status = 404
    page.error = { message: `Not Found: /${PROBE}`, requestId: "req-404" }
    page.data = { authenticated }
    page.url = new URL(`http://localhost/${encodeURIComponent(PROBE)}`)
    const rendered = render(ErrorPage)
    return { body: decode(rendered.body), head: rendered.head }
  }

  it("shows the not-found title, one generic sentence and the Dashboard as the one primary action", () => {
    const { body } = notFound(true)
    expect(body).toContain("Page not found")
    expect(body).toContain('data-testid="error-page"')
    expect(body).toContain('data-status="404"')
    expect(body.match(/class="btn-primary"/g)).toHaveLength(1)
    expect(body).toMatch(/<a[^>]*href="\/"[^>]*class="btn-primary"|<a[^>]*class="btn-primary"[^>]*href="\/"/)
    expect(body).toContain("Back to Dashboard")
  })

  it("offers sign in instead of the Dashboard when signed out", () => {
    const { body } = notFound(false)
    expect(body).toContain('href="/login"')
    expect(body).toContain("Sign in")
    expect(body).not.toContain("Back to Dashboard")
  })

  it("never echoes the requested path, the framework message or the request id", () => {
    const { body } = notFound(true)
    expect(body).not.toContain("zz-probe")
    expect(body).not.toContain("owned")
    expect(body).not.toContain("Not Found:")
    expect(body).not.toContain("req-404")
  })

  it("asks search engines not to index the page and sets a title", () => {
    const { head } = notFound(true)
    expect(head).toContain('<meta name="robots" content="noindex, nofollow"')
    expect(head).toContain("Page not found")
  })
})

describe("+error.svelte status states", () => {
  it.each([
    [400, "Bad request"],
    [401, "Sign in required"],
    [403, "Access denied"],
    [405, "Action not allowed"],
    [409, "Something changed"],
    [413, "Request too large"],
    [429, "Too many requests"],
    [500, "Something went wrong"],
    [502, "Service error"],
    [503, "Service unavailable"],
    [504, "Request timed out"],
  ])("renders %p as %p with the status code", (status, title) => {
    page.status = status
    page.error = { message: "An unexpected error occurred" }
    const body = decode(render(ErrorPage).body)
    expect(body).toContain(title)
    expect(body).toContain(`data-status="${status}"`)
  })

  it("never renders the error message of a server failure", () => {
    page.status = 500
    page.error = { message: 'relation "user" does not exist at /srv/app/db.ts:42', requestId: "req-500" }
    const body = decode(render(ErrorPage).body)
    expect(body).not.toContain("relation")
    expect(body).not.toContain("/srv/app")
    expect(body).toContain("req-500")
  })

  it("never renders a thrown 403 message that could name the permission", () => {
    page.status = 403
    page.error = { message: "Requires manage_models permission" }
    const body = decode(render(ErrorPage).body)
    expect(body).toContain("Access denied")
    expect(body).not.toContain("manage_models")
  })

  it("sends a 401 to sign in", () => {
    page.status = 401
    page.error = { message: "Unauthorized" }
    const body = decode(render(ErrorPage).body)
    expect(body).toContain('href="/login"')
  })
})
