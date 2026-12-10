import { describe, expect, it } from "bun:test"
import { join } from "node:path"
import { NOT_CONFIGURED_MESSAGE } from "./not-configured"

async function contributedCommands(): Promise<readonly string[]> {
  const manifestPath = join(import.meta.dir, "..", "..", "package.json")
  const manifest = (await Bun.file(manifestPath).json()) as {
    contributes: { commands: { command: string; title: string }[] }
  }
  return manifest.contributes.commands.map((entry) => entry.command)
}

describe("NOT_CONFIGURED_MESSAGE", () => {
  it("starts with the not-configured statement the launch gate surfaces", () => {
    expect(NOT_CONFIGURED_MESSAGE.startsWith("Ellmgate is not configured")).toBe(true)
  })

  it("sends the person to their IT administrator instead of a command", () => {
    expect(NOT_CONFIGURED_MESSAGE).toContain("Enrolment needs administrator rights.")
    expect(NOT_CONFIGURED_MESSAGE).toContain("Ask your IT administrator to enrol this device.")
    expect(NOT_CONFIGURED_MESSAGE).not.toMatch(/Enrol Device|enrolment token|enrolment link/i)
  })

  it("contributes no command that enrols or unenrols the device", async () => {
    const commands = await contributedCommands()
    expect(commands).toContain("ellmgate.enrollment.status")
    expect(commands).not.toContain("ellmgate.enrollment.enrol")
    expect(commands).not.toContain("ellmgate.enrollment.unenrol")
  })

  it("does not send a release user to a setting a release build ignores", () => {
    expect(NOT_CONFIGURED_MESSAGE).not.toContain("ellmgate.adminConsoleUrl")
  })

  it("no longer mentions pre-configured builds or the downloads page", () => {
    expect(NOT_CONFIGURED_MESSAGE).not.toMatch(/pre-configured|enterprise build|downloads page/i)
  })
})
