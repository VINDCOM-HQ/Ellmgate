import { describe, expect, it } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"

registerSvelteSsr()

const { default: ActivationPrivacyNotice } = await import("./ActivationPrivacyNotice.svelte")

function body(kind: "activate" | "request"): string {
  return render(ActivationPrivacyNotice, { props: { kind } }).body
}

describe("ActivationPrivacyNotice", () => {
  it("shows what an activation sends and links to the privacy policy in a new tab", () => {
    const html = body("activate")
    expect(html).toContain("Activating sends VINDCOM")
    expect(html).toContain('href="https://ellmgate.ai/privacy"')
    expect(html).toContain('target="_blank"')
    expect(html).toContain('rel="noopener noreferrer"')
  })

  it("mentions the optional notes and encryption for an interest request", () => {
    const html = body("request")
    expect(html).toContain("Registering interest sends VINDCOM")
    expect(html).toContain("encrypted")
  })
})
