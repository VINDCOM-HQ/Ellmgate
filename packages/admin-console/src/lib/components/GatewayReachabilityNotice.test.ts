import { describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"
import { GATEWAY_SETUP_DOCS_URL } from "#lib/gateway-reachability.ts"

registerSvelteSsr()

const appPage: { data: Record<string, unknown> } = { data: {} }
mock.module("$app/state", () => ({ page: appPage }))

const { default: GatewayUnreachableAlert } = await import("./GatewayUnreachableAlert.svelte")
const { default: GatewayReachabilityNotice } = await import("./GatewayReachabilityNotice.svelte")

describe("gateway unreachable alert", () => {
  it("says the console cannot reach the gateway and links to the public setup guide", () => {
    const body = render(GatewayUnreachableAlert).body
    expect(body).toContain("The console cannot reach the gateway.")
    expect(body).toContain("GATEWAY_CONFIG_TRUST_ANCHOR")
    expect(body).toContain("GATEWAY_URL")
    expect(body).toContain(`href="${GATEWAY_SETUP_DOCS_URL}"`)
    expect(body).toContain('rel="noopener noreferrer"')
    expect(body).toContain('role="status"')
    expect(body).toContain("alert-warning")
  })
})

describe("gateway reachability notice", () => {
  it("renders nothing on the server, so it never blocks or delays the page", () => {
    appPage.data = { permissionFlags: { console_access: true, manage_platform: true } }
    expect(render(GatewayReachabilityNotice).body).not.toContain("cannot reach the gateway")
  })
})
