import { describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"
import { describeSessionAssurance } from "#lib/session-assurance-view.ts"

registerSvelteSsr()
mock.module("#lib/stores/toast.svelte.ts", () => ({ addToast: () => undefined }))

const { default: SessionAssurancePanel } = await import("./SessionAssurancePanel.svelte")

function html(data: Record<string, unknown>): string {
  return render(SessionAssurancePanel, { props: { initialView: describeSessionAssurance({ data }) } }).body
}

describe("SessionAssurancePanel", () => {
  it("warns and asks for an acknowledgement before strict mode for an identity provider nobody has signed in through", () => {
    const body = html({ assurance: "unknown", provider: "oidc", observed: false, pinned: false })
    expect(body).toContain('data-testid="session-assurance-unobserved"')
    expect(body).toContain("No agent has signed in through this identity provider yet")
    expect(body).toContain('data-testid="session-assurance-acknowledge"')
  })

  it("shows no acknowledgement once an agent has signed in through the identity provider", () => {
    const body = html({ assurance: "idp_auth_time", provider: "oidc", observed: true, pinned: false })
    expect(body).not.toContain('data-testid="session-assurance-unobserved"')
    expect(body).toContain("Require auth_time (strict)")
  })
})
