import { describe, expect, it } from "bun:test"
import { join } from "node:path"
import { NOT_CONFIGURED_MESSAGE } from "./not-configured"

const ENROL_COMMAND_TITLE = "Ellmgate: Enrol Device"

async function enrolCommandTitle(): Promise<string | undefined> {
  const manifestPath = join(import.meta.dir, "..", "..", "package.json")
  const manifest = (await Bun.file(manifestPath).json()) as {
    contributes: { commands: { command: string; title: string }[] }
  }
  return manifest.contributes.commands.find((entry) => entry.command === "ellmgate.enrollment.enrol")?.title
}

describe("NOT_CONFIGURED_MESSAGE", () => {
  it("starts with the not-configured statement the launch gate surfaces", () => {
    expect(NOT_CONFIGURED_MESSAGE.startsWith("Ellmgate is not configured.")).toBe(true)
  })

  it("names the enrol command exactly as the extension contributes it", async () => {
    expect(await enrolCommandTitle()).toBe(ENROL_COMMAND_TITLE)
    expect(NOT_CONFIGURED_MESSAGE).toContain(`"${ENROL_COMMAND_TITLE}"`)
  })

  it("points to the Admin Console enrolment token and to an administrator", () => {
    expect(NOT_CONFIGURED_MESSAGE).toContain("enrolment token")
    expect(NOT_CONFIGURED_MESSAGE).toContain("Admin Console")
    expect(NOT_CONFIGURED_MESSAGE).toMatch(/ask your administrator/i)
  })

  it("does not send a release user to a setting a release build ignores", () => {
    expect(NOT_CONFIGURED_MESSAGE).not.toContain("ellmgate.adminConsoleUrl")
  })

  it("no longer mentions pre-configured builds or the downloads page", () => {
    expect(NOT_CONFIGURED_MESSAGE).not.toMatch(/pre-configured|enterprise build|downloads page/i)
  })
})
