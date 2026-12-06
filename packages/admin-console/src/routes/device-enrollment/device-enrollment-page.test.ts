import { describe, expect, it } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

const pageSource = readFileSync(join(import.meta.dir, "+page.svelte"), "utf8")
const componentDir = join(import.meta.dir, "..", "..", "lib", "components", "enrollment")
const componentSources = readdirSync(componentDir)
  .filter((file) => file.endsWith(".svelte"))
  .map((file) => readFileSync(join(componentDir, file), "utf8"))
const enrollmentApi = join(import.meta.dir, "..", "api", "v1", "enrollment")
const signingSecretRoute = join(import.meta.dir, "..", "api", "v1", "tenant", "signing-secret", "+server.ts")

describe("Device enrolment page master-secret exposure", () => {
  it("never tells admins to put the master signing secret in an agent environment", () => {
    expect(pageSource).not.toContain("ELLMGATE_CONFIG_SIGNING_SECRET")
    expect(pageSource).not.toMatch(/reveal and copy/i)
  })

  it("never fetches the master signing secret", () => {
    expect(pageSource).not.toContain("/api/v1/tenant/signing-secret")
    expect(pageSource).not.toMatch(/configSigningSecret/)
  })

  it("does not claim pre-configured binaries embed the signing secret", () => {
    expect(pageSource).not.toMatch(/embed[^.]*signing secret/i)
  })

  it("mentions the admin console URL override only as a development-only help note", () => {
    expect(pageSource).toContain("Development builds can point at this console with ELLMGATE_ADMIN_CONSOLE_URL")
    expect(pageSource).toContain("Installed builds")
    expect(pageSource).toContain("ignore this variable")
    expect(pageSource).not.toContain("Manual Environment Setup")
    expect(pageSource).not.toContain("Devices that are not enrolled can still point at this admin console")
  })

  it("has no endpoint that returns the master signing secret", () => {
    expect(existsSync(signingSecretRoute)).toBe(false)
  })
})

describe("Device enrolment page", () => {
  it("no longer offers binary patching, template uploads or a recoverable token", () => {
    expect(pageSource).not.toContain("/api/v1/enrollment/download")
    expect(pageSource).not.toContain("/api/v1/enrollment/templates")
    expect(existsSync(join(enrollmentApi, "download", "+server.ts"))).toBe(false)
    expect(existsSync(join(enrollmentApi, "templates", "+server.ts"))).toBe(false)
  })

  it("labels client-reported device details as reported", () => {
    const table = componentSources.join(" ")
    expect(table).toContain("Hostname (reported)")
    expect(table).toContain("Platform (reported)")
  })

  it("uses design-guide classes and semantic tokens, never raw palette colours", () => {
    for (const source of [pageSource, ...componentSources]) {
      expect(source).not.toMatch(/(?<![{\w])#[0-9a-fA-F]{3,8}\b/)
      expect(source).not.toMatch(/\b(?:bg|text|border)-(?:red|amber|emerald|green|slate|blue|gray)-\d{2,3}\b/)
    }
  })

  it("tells the owner how revoke-all step-up works", () => {
    expect(componentSources.join(" ")).toContain("Owner password (local accounts)")
  })

  it("never tells admins to run an ellmgate enroll command no installed binary accepts", () => {
    for (const source of [pageSource, ...componentSources]) {
      expect(source).not.toMatch(/\bellmgate enroll\b/)
    }
  })

  it("hands the show-once dialog the deployment fingerprint and the development flag", () => {
    expect(pageSource).toContain("fingerprint={identity?.deploymentFingerprint ?? null}")
    expect(pageSource).toContain("development={dev}")
    expect(pageSource).toContain("The WebUI does not enrol.")
  })

  it("keeps bulk tokens for MDM and points one-device enrolment at a single-device token", () => {
    expect(pageSource).toContain("Bulk tokens are only for MDM")
    expect(pageSource).toContain("To enrol one person's device, create a single-device token.")
    expect(pageSource).toContain("ellmgate-tui is on the PATH only on Linux")
  })

  it("labels the bulk option in the create dialog as MDM machine enrolment only", () => {
    const dialog = readFileSync(join(componentDir, "CreateEnrollmentTokenDialog.svelte"), "utf8")
    expect(dialog).toContain("Only for MDM machine enrolment: installers enrol many machines")
    expect(dialog).toContain("Do not give it to device owners; use Single device for one person's")
  })

  it("keeps the security notes on tokens and device-reported details", () => {
    expect(pageSource).toContain("Shown once at creation")
    expect(pageSource).toContain("Hostname and platform are reported by the device and not verified")
  })

  it("is served only at /device-enrollment, with no downloads route left behind", () => {
    expect(existsSync(join(import.meta.dir, "..", "downloads"))).toBe(false)
  })

  it("shows the deployment ID and fingerprint with copy buttons for MDM policy", () => {
    const view = readFileSync(
      join(import.meta.dir, "..", "..", "lib", "enrollment", "deployment-identity-view.ts"),
      "utf8",
    )
    const sources = [...componentSources, view].join(" ")
    expect(pageSource).toContain("DeploymentIdentityCard")
    expect(sources).toContain("Deployment ID")
    expect(sources).toContain("Deployment fingerprint")
    expect(sources).toContain("ExpectedDeploymentId")
  })
})
