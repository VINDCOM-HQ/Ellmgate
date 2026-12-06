import { describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"

registerSvelteSsr()
mock.module("#lib/stores/toast.svelte.ts", () => ({ addToast: () => undefined }))

const { default: UpdateBanner } = await import("./UpdateBanner.svelte")

const updates = [
  {
    component: "admin_console" as const,
    currentVersion: "1.0.0",
    latestVersion: "1.1.0",
    releaseUrl: "https://github.com/example/ellmgate/releases/tag/v1.1.0",
  },
]

function body(canDismiss: boolean | undefined): string {
  return render(UpdateBanner, { props: canDismiss === undefined ? { updates } : { updates, canDismiss } }).body
}

describe("UpdateBanner", () => {
  it("shows the update notice to everyone but the dismiss button only to manage_platform", () => {
    for (const html of [body(false), body(undefined)]) {
      expect(html).toContain("v1.1.0")
      expect(html).not.toContain("Dismiss update notification")
    }
    const admin = body(true)
    expect(admin).toContain("v1.1.0")
    expect(admin).toContain('aria-label="Dismiss update notification for everyone"')
  })
})
