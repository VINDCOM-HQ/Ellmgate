import { EnrollmentTarget } from "@vindcom/platform-core/enrollment/enrollment-target"
import type { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
import { BROWSER_SCOPE_NOTE } from "#lib/enrollment/enrolled-device-view.ts"

export namespace EnrollmentInstructions {
  export type Command = {
    readonly label: string | null
    readonly line: string
  }

  export type Step = {
    readonly title: string
    readonly text: string
    readonly commands: readonly Command[]
    readonly note?: string
  }

  export type Input = {
    readonly tokenClass: EnrollmentToken.TokenClass
    readonly consoleUrl: string
    readonly fingerprint: string | null
    readonly development: boolean
    readonly makRequired?: boolean
  }

  export type Instructions = {
    readonly fingerprint: string | null
    readonly fingerprintText: string
    readonly steps: readonly Step[]
  }

  export const LINUX_TUI = "ellmgate-tui"
  export const WINDOWS_TUI = '& "$env:ProgramFiles\\Ellmgate\\ellmgate-tui.exe"'
  export const MACOS_TUI = '"/Library/Application Support/ellmgate/bin/ellmgate-tui"'
  export const DEVELOPMENT_TUI = "bun run --cwd packages/ellmgate-tui dev:community --"
  export const MACHINE_COMMAND = "ellmgate-engine enroll --machine --token-file <path>"

  export const ENGINE_LOCATIONS =
    "ellmgate-engine is /usr/bin/ellmgate-engine on Linux, C:\\Program Files\\Ellmgate\\ellmgate-engine.exe on Windows and /Library/Application Support/ellmgate/bin/ellmgate-engine on macOS."

  const SHELL_SAFE = /^[A-Za-z0-9:/._~%-]+$/

  function shellArgument(value: string): string {
    return SHELL_SAFE.test(value) ? value : `'${value.replaceAll("'", "%27")}'`
  }

  export function tuiCommand(program: string, consoleUrl: string, fingerprint: string | null): string {
    const expected = fingerprint ? ` --fingerprint ${fingerprint}` : ""
    return `${program} enroll ${shellArgument(consoleUrl)} --token-stdin${expected}`
  }

  export function installedTuiCommands(consoleUrl: string, fingerprint: string | null): readonly Command[] {
    return [
      { label: "Linux", line: tuiCommand(LINUX_TUI, consoleUrl, fingerprint) },
      { label: "Windows (PowerShell)", line: tuiCommand(WINDOWS_TUI, consoleUrl, fingerprint) },
      { label: "macOS", line: tuiCommand(MACOS_TUI, consoleUrl, fingerprint) },
    ]
  }

  function verifiedFingerprint(fingerprint: string | null): string | null {
    return fingerprint ? EnrollmentTarget.formatFingerprint(fingerprint) : null
  }

  function fingerprintText(formatted: string | null, tokenClass: EnrollmentToken.TokenClass): string {
    if (tokenClass === "bulk") {
      return formatted
        ? "Machine policy pins this deployment, so machines do not ask anyone to confirm it. Use it to check the values in your MDM package."
        : "The deployment fingerprint could not be loaded. Check the values in your MDM package against This deployment on this page."
    }
    return formatted
      ? "Every client shows this deployment fingerprint before it saves the enrolment. It must match; if it does not, the device is talking to a different console."
      : "The deployment fingerprint could not be loaded. Compare the fingerprint the device shows with This deployment on this page before you confirm."
  }

  function terminalStep(input: Input, fingerprint: string | null): Step {
    const check = fingerprint
      ? "The token is not shown, and the TUI checks the deployment fingerprint for you."
      : "The token is not shown. Confirm the deployment fingerprint when the TUI asks."
    return {
      title: "Terminal (TUI)",
      text: `Run the command for the device's system, then paste the token and press Enter. ${check}`,
      commands: installedTuiCommands(input.consoleUrl, fingerprint),
      note: "ellmgate-tui is on the PATH only on Linux; the Windows and macOS commands give its full installed path.",
    }
  }

  function developmentStep(input: Input, fingerprint: string | null): Step {
    return {
      title: "Development checkout",
      text: "From the repository root, run the TUI this way instead.",
      commands: [{ label: null, line: tuiCommand(DEVELOPMENT_TUI, input.consoleUrl, fingerprint) }],
      note: "Development Desktop builds do not register ellmgate:// links; paste the link under Settings, Device enrolment.",
    }
  }

  const DESKTOP_STEP: Step = {
    title: "Desktop app",
    text: "Open the enrolment link on the device, or paste it under Settings, Device enrolment. Every Ellmgate installer includes the Desktop app, which opens ellmgate:// links.",
    commands: [],
  }

  const VSCODE_STEP: Step = {
    title: "VS Code",
    text: "Run Ellmgate: Enrol Device from the Command Palette and paste the enrolment link.",
    commands: [],
  }

  const SHARED_STEP: Step = {
    title: "One enrolment per user",
    text: "Enrolling once covers the Desktop app, VS Code and the TUI for that user on the device.",
    commands: [],
  }

  const BROWSER_STEP: Step = {
    title: "WebUI",
    text: `The WebUI does not enrol. ${BROWSER_SCOPE_NOTE}`,
    commands: [],
  }

  const MDM_STEP: Step = {
    title: "MDM rollout",
    text: "Save the token to a file only SYSTEM or root can read and give its path to the installer as ELLMGATE_TOKEN_FILE, with ELLMGATE_CONSOLE_URL, ELLMGATE_DEPLOYMENT_ID and ELLMGATE_PINNED_KEYS from This deployment. The installer runs this as SYSTEM or root and deletes the token file.",
    commands: [{ label: null, line: MACHINE_COMMAND }],
    note: ENGINE_LOCATIONS,
  }

  const MAK_STEP: Step = {
    title: "Machine attestation key",
    text: "This token requires a machine attestation key, so only Windows machine enrolments can use it. macOS and Linux machines need a token without this requirement.",
    commands: [],
  }

  const MACHINE_USERS_STEP: Step = {
    title: "Users on the machine",
    text: "Each user who signs in on a machine-enrolled device registers their own device key.",
    commands: [],
  }

  const SINGLE_DEVICE_STEP: Step = {
    title: "One person's device",
    text: "A bulk token is only for MDM machine enrolment; do not give it to device owners. To enrol one person's device in the Desktop app, VS Code or the TUI, create a Single device token instead.",
    commands: [],
  }

  function bulkSteps(input: Input): readonly Step[] {
    const attestation = input.makRequired ? [MAK_STEP] : []
    return [MDM_STEP, ...attestation, MACHINE_USERS_STEP, SINGLE_DEVICE_STEP, BROWSER_STEP]
  }

  function singleDeviceSteps(input: Input, expected: string | null): readonly Step[] {
    const development = input.development ? [developmentStep(input, expected)] : []
    return [DESKTOP_STEP, VSCODE_STEP, terminalStep(input, expected), ...development, SHARED_STEP, BROWSER_STEP]
  }

  export function build(input: Input): Instructions {
    const fingerprint = verifiedFingerprint(input.fingerprint)
    const expected = fingerprint ? input.fingerprint : null
    return {
      fingerprint,
      fingerprintText: fingerprintText(fingerprint, input.tokenClass),
      steps: input.tokenClass === "bulk" ? bulkSteps(input) : singleDeviceSteps(input, expected),
    }
  }
}
