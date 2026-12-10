import { describe, expect, it } from "bun:test"
import { render } from "svelte/server"
import { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
import { registerSvelteSsr } from "../../../../test-support/svelte-ssr.ts"

registerSvelteSsr()

const { default: EnrollmentTokenSecret } = await import("./EnrollmentTokenSecret.svelte")

const CONSOLE = "https://console.example.com"
const FINGERPRINT = "56e14d7e3cb7b2c63d511acf38704003"
const ROW_ID = "3b7d2f64-0c1e-4a8b-9d5f-6e2a1c4b8f90"
const TOKEN = ["egt", `${ROW_ID}.${"A".repeat(43)}`].join("_")

function created(
  tokenClass: EnrollmentToken.TokenClass,
  makRequirement: EnrollmentToken.MakRequirement = "optional",
): EnrollmentToken.Created {
  return EnrollmentToken.Created.parse({
    id: ROW_ID,
    tenantId: "8c1f0b9e-2d4a-4b6c-9e1f-0a2b3c4d5e6f",
    tokenClass,
    label: "Laptop for Sam",
    maxActivations: 1,
    activationCount: 0,
    deviceCount: 0,
    hourlyCap: null,
    expiresAt: "2026-11-23T10:10:00.000Z",
    revoked: false,
    makRequirement,
    usageAlertedAt: null,
    createdBy: "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
    createdByEmail: null,
    createdAt: "2026-11-23T10:00:00.000Z",
    updatedAt: "2026-11-23T10:00:00.000Z",
    token: TOKEN,
    enrollmentLink: `ellmgate://enroll?console=${encodeURIComponent(CONSOLE)}#token=${TOKEN}`,
  })
}

function body(props: Record<string, unknown>): string {
  return render(EnrollmentTokenSecret, { props: { consoleUrl: CONSOLE, ...props } })
    .body.replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
}

describe("EnrollmentTokenSecret", () => {
  it("renders nothing until a token was created", () => {
    expect(body({ created: null })).not.toContain("Token created")
  })

  it("gives per-client instructions with the working TUI command and the fingerprint to compare", () => {
    const html = body({ created: created("link"), fingerprint: FINGERPRINT })
    expect(html).toContain(`ellmgate-tui enroll ${CONSOLE} --token-stdin --fingerprint ${FINGERPRINT}`)
    expect(html).toContain(
      `& "$env:ProgramFiles\\Ellmgate\\ellmgate-tui.exe" enroll ${CONSOLE} --token-stdin --fingerprint ${FINGERPRINT}`,
    )
    expect(html).toContain(
      `"/Library/Application Support/ellmgate/bin/ellmgate-tui" enroll ${CONSOLE} --token-stdin --fingerprint ${FINGERPRINT}`,
    )
    expect(html).toContain("Windows (PowerShell)")
    expect(html).toContain("Copy link")
    expect(html).toContain("56e1 4d7e 3cb7 b2c6 3d51 1acf 3870 4003")
    expect(html).toContain("Administrator rights")
    expect(html).toContain("elevated administrator shell")
    expect(html).not.toContain("Ellmgate: Enrol Device")
    expect(html).toContain("The WebUI does not enrol.")
    expect(html).toContain("expires 10 minutes after creation")
    expect(html).not.toContain("ellmgate enroll ")
    expect(html).not.toContain("bun run --cwd")
  })

  it("shows only the MDM route for bulk tokens, without the link or a per-user command", () => {
    const html = body({ created: created("bulk"), fingerprint: FINGERPRINT, development: true })
    expect(html).toContain("ellmgate-engine enroll --machine --token-file <path>")
    expect(html).toContain("ELLMGATE_DEPLOYMENT_ID")
    expect(html).toContain("Put it only in your MDM package")
    expect(html).toContain("create a Single device token instead")
    expect(html).not.toContain("Copy link")
    expect(html).not.toContain("ellmgate://")
    expect(html).not.toContain("ellmgate-tui")
    expect(html).not.toContain("bun run --cwd")
    expect(html).not.toContain("expires 10 minutes after creation")
    expect(html).not.toContain("Machine attestation key")
  })

  it("says when a bulk token requires a machine attestation key", () => {
    const html = body({ created: created("bulk", "required"), fingerprint: FINGERPRINT })
    expect(html).toContain("only Windows machine enrolments")
  })

  it("shows the development command only in development", () => {
    expect(body({ created: created("link"), fingerprint: FINGERPRINT, development: true })).toContain(
      "bun run --cwd packages/ellmgate-tui dev:community -- enroll",
    )
  })

  it("asks the user to compare the fingerprint when it could not be loaded", () => {
    const html = body({ created: created("link"), fingerprint: null })
    expect(html).toContain(`ellmgate-tui enroll ${CONSOLE} --token-stdin<`)
    expect(html).toContain("could not be loaded")
  })
})
