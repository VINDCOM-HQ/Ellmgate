import { describe, expect, it } from "bun:test"
import { BROWSER_SCOPE_NOTE } from "#lib/enrollment/enrolled-device-view.ts"
import { EnrollmentInstructions } from "./enrollment-instructions.ts"

const CONSOLE = "https://console.example.com"
const FINGERPRINT = "56e14d7e3cb7b2c63d511acf38704003"

function build(overrides: Partial<EnrollmentInstructions.Input> = {}): EnrollmentInstructions.Instructions {
  return EnrollmentInstructions.build({
    tokenClass: "link",
    consoleUrl: CONSOLE,
    fingerprint: FINGERPRINT,
    development: false,
    ...overrides,
  })
}

function commands(instructions: EnrollmentInstructions.Instructions): readonly string[] {
  return instructions.steps.flatMap((entry) => entry.commands.map((command) => command.line))
}

function step(
  instructions: EnrollmentInstructions.Instructions,
  title: string,
): EnrollmentInstructions.Step | undefined {
  return instructions.steps.find((entry) => entry.title === title)
}

const WINDOWS_TUI = '& "$env:ProgramFiles\\Ellmgate\\ellmgate-tui.exe"'
const MACOS_TUI = '"/Library/Application Support/ellmgate/bin/ellmgate-tui"'
const LINUX = `ellmgate-tui enroll ${CONSOLE} --token-stdin --fingerprint ${FINGERPRINT}`
const WINDOWS = `${WINDOWS_TUI} enroll ${CONSOLE} --token-stdin --fingerprint ${FINGERPRINT}`
const MACOS = `${MACOS_TUI} enroll ${CONSOLE} --token-stdin --fingerprint ${FINGERPRINT}`

describe("EnrollmentInstructions", () => {
  it("gives a TUI command each installed system accepts, with the fingerprint it checks", () => {
    const instructions = build()
    expect(commands(instructions)).toEqual([LINUX, WINDOWS, MACOS])
    expect(step(instructions, "Terminal (TUI)")?.commands.map((command) => command.label)).toEqual([
      "Linux",
      "Windows (PowerShell)",
      "macOS",
    ])
    expect(instructions.fingerprint).toBe("56e1 4d7e 3cb7 b2c6 3d51 1acf 3870 4003")
    expect(instructions.steps.map((entry) => entry.title)).toEqual([
      "Administrator rights",
      "Terminal (TUI)",
      "One enrolment per user",
      "WebUI",
    ])
  })

  it("tells IT that enrolment needs administrator rights and never sends people to the Desktop app or VS Code", () => {
    for (const development of [false, true]) {
      const instructions = build({ development })
      expect(step(instructions, "Administrator rights")?.text).toContain("needs administrator rights")
      expect(step(instructions, "Terminal (TUI)")?.text).toContain("elevated administrator shell")
      const text = instructions.steps.map((entry) => `${entry.text} ${entry.note ?? ""}`).join(" ")
      expect(text).not.toContain("Enrol Device")
      expect(text).not.toContain("Settings, Device enrolment")
    }
  })

  it("never tells anyone to run the Desktop binary or to put the token on the command line", () => {
    for (const tokenClass of ["link", "bulk"] as const) {
      for (const development of [false, true]) {
        for (const command of commands(build({ tokenClass, development }))) {
          expect(command).not.toMatch(/^ellmgate enroll/)
          expect(command).not.toContain("egt_")
          expect(command).not.toContain("--token ")
          expect(command).not.toContain("ellmgate://")
        }
      }
    }
  })

  it("quotes the installed TUI paths that contain spaces", () => {
    const [linux, windows, macos] = EnrollmentInstructions.installedTuiCommands(CONSOLE, null)
    expect(linux?.line.startsWith("ellmgate-tui enroll ")).toBe(true)
    expect(windows?.line.startsWith(`${WINDOWS_TUI} enroll `)).toBe(true)
    expect(windows?.line).toContain('"$env:ProgramFiles\\Ellmgate\\ellmgate-tui.exe"')
    expect(macos?.line.startsWith(`${MACOS_TUI} enroll `)).toBe(true)
    expect(macos?.line).toContain('"/Library/Application Support/ellmgate/bin/ellmgate-tui"')
    expect(step(build(), "Terminal (TUI)")?.note).toContain("PATH only on Linux")
  })

  it("leaves the fingerprint to the interactive prompt when it could not be loaded", () => {
    const instructions = build({ fingerprint: null })
    expect(instructions.fingerprint).toBeNull()
    expect(commands(instructions)).toEqual([
      `ellmgate-tui enroll ${CONSOLE} --token-stdin`,
      `${WINDOWS_TUI} enroll ${CONSOLE} --token-stdin`,
      `${MACOS_TUI} enroll ${CONSOLE} --token-stdin`,
    ])
    expect(instructions.fingerprintText).toContain("This deployment")
    expect(step(instructions, "Terminal (TUI)")?.text).toContain("Confirm the deployment fingerprint")
  })

  it("never puts a malformed fingerprint into a command", () => {
    const instructions = build({ fingerprint: "zz; rm -rf /" })
    expect(instructions.fingerprint).toBeNull()
    expect(commands(instructions).join(" ")).not.toContain("--fingerprint")
  })

  it("adds the development command only for a development console", () => {
    expect(build().steps.some((entry) => entry.title === "Development checkout")).toBe(false)
    const development = build({ development: true })
    expect(commands(development)).toContain(
      `bun run --cwd packages/ellmgate-tui dev:community -- enroll ${CONSOLE} --token-stdin --fingerprint ${FINGERPRINT}`,
    )
    expect(step(development, "Development checkout")?.note).toContain("elevated administrator shell")
  })

  it("tells MDM admins to redeem bulk tokens as machine enrolments with the deployment values", () => {
    const instructions = build({ tokenClass: "bulk" })
    const mdm = instructions.steps[0]
    expect(mdm?.title).toBe("MDM rollout")
    expect(mdm?.commands).toEqual([{ label: null, line: "ellmgate-engine enroll --machine --token-file <path>" }])
    for (const property of [
      "ELLMGATE_TOKEN_FILE",
      "ELLMGATE_CONSOLE_URL",
      "ELLMGATE_DEPLOYMENT_ID",
      "ELLMGATE_PINNED_KEYS",
    ]) {
      expect(mdm?.text).toContain(property)
    }
    expect(mdm?.note).toContain("/usr/bin/ellmgate-engine")
    expect(instructions.fingerprintText).toContain("Machine policy pins this deployment")
  })

  it("never offers a bulk token for a per-user enrolment on one device", () => {
    for (const development of [false, true]) {
      const instructions = build({ tokenClass: "bulk", development })
      expect(instructions.steps.map((entry) => entry.title)).toEqual([
        "MDM rollout",
        "Users on the machine",
        "One person's device",
        "WebUI",
      ])
      expect(commands(instructions)).toEqual(["ellmgate-engine enroll --machine --token-file <path>"])
      expect(step(instructions, "One person's device")?.text).toContain("create a Single device token instead")
    }
  })

  it("says a token that requires a machine attestation key works only for Windows machine enrolment", () => {
    expect(step(build({ tokenClass: "bulk" }), "Machine attestation key")).toBeUndefined()
    const attested = step(build({ tokenClass: "bulk", makRequired: true }), "Machine attestation key")
    expect(attested?.text).toContain("only Windows machine enrolments")
  })

  it("is explicit that the WebUI does not enrol", () => {
    expect(step(build(), "WebUI")?.text).toBe(`The WebUI does not enrol. ${BROWSER_SCOPE_NOTE}`)
  })

  it("quotes a console address a shell would split", () => {
    expect(EnrollmentInstructions.tuiCommand("ellmgate-tui", "https://c.example.com/a b'c", null)).toBe(
      "ellmgate-tui enroll 'https://c.example.com/a b%27c' --token-stdin",
    )
  })
})
