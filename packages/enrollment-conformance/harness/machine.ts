import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
import { Processes } from "./processes"

export type MachineMode = "sudo" | "elevated"

export type CliResult = {
  readonly code: number
  readonly json: Record<string, unknown> | null
  readonly stderr: string
}

const LINUX_MACHINE_DIR = "/etc/ellmgate"
const LINUX_CLI_ROOT = "/var/lib/ellmgate-conformance"
const SYSTEM_SID = "*S-1-5-18"
const ADMINISTRATORS_SID = "*S-1-5-32-544"
const USERS_SID = "*S-1-5-32-545"

const WINDOWS_POLICY_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$key = 'HKLM:\\SOFTWARE\\Policies\\Ellmgate'",
  "New-Item -Path $key -Force | Out-Null",
  "New-ItemProperty -Path $key -Name ConsoleUrl -PropertyType String -Value $env:CONFORMANCE_POLICY_CONSOLE_URL -Force | Out-Null",
  "New-ItemProperty -Path $key -Name ExpectedDeploymentId -PropertyType String -Value $env:CONFORMANCE_POLICY_DEPLOYMENT_ID -Force | Out-Null",
  "New-ItemProperty -Path $key -Name PinnedKeys -PropertyType String -Value $env:CONFORMANCE_POLICY_PINNED_KEYS -Force | Out-Null",
  "$acl = New-Object System.Security.AccessControl.RegistrySecurity",
  "$acl.SetAccessRuleProtection($true, $false)",
  "$system = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-18')",
  "$admins = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-544')",
  "$users = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-545')",
  "$inherit = [System.Security.AccessControl.InheritanceFlags]::ContainerInherit",
  "$none = [System.Security.AccessControl.PropagationFlags]::None",
  "$allow = [System.Security.AccessControl.AccessControlType]::Allow",
  "$acl.AddAccessRule((New-Object System.Security.AccessControl.RegistryAccessRule($system, 'FullControl', $inherit, $none, $allow)))",
  "$acl.AddAccessRule((New-Object System.Security.AccessControl.RegistryAccessRule($admins, 'FullControl', $inherit, $none, $allow)))",
  "$acl.AddAccessRule((New-Object System.Security.AccessControl.RegistryAccessRule($users, 'ReadKey', $inherit, $none, $allow)))",
  "$acl.SetOwner($admins)",
  "Set-Acl -Path $key -AclObject $acl",
].join("\n")

function assertCleanEnv(env: Record<string, string>): void {
  for (const [name, value] of Object.entries(env)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || /[\r\n\0]/.test(value))
      throw new Error(`unsafe environment entry ${name}`)
  }
}

async function mustRun(command: readonly string[], env: Record<string, string>, what: string): Promise<void> {
  const result = await Processes.run(command, env)
  if (result.code !== 0) throw new Error(`${what} failed with exit code ${result.code}: ${result.stderr.slice(0, 500)}`)
}

export namespace Machine {
  export function assertEphemeral(env: Record<string, string | undefined>): void {
    if (env.CI !== "true" || env.CONFORMANCE_EPHEMERAL_RUNNER !== "1") {
      throw new Error(
        "machine-scope enrolment runs only on an ephemeral CI runner (CI=true and CONFORMANCE_EPHEMERAL_RUNNER=1); it never touches a developer machine",
      )
    }
  }

  export function machineDir(platform: NodeJS.Platform): string {
    if (platform === "win32") return join(process.env.ProgramData ?? "C:\\ProgramData", "Ellmgate", "Machine")
    return LINUX_MACHINE_DIR
  }

  export function policyDocument(identity: EnrollmentToken.DeploymentIdentity, consoleUrl: string) {
    return { consoleUrl, expectedDeploymentId: identity.deploymentId, pinnedKeys: [identity.signingKey] }
  }

  export function expectedAttestation(platform: NodeJS.Platform): readonly string[] {
    return platform === "win32" ? ["software", "tpm"] : ["none"]
  }

  export function expectedBinding(platform: NodeJS.Platform): "machine_attested" | "asserted" {
    return platform === "win32" ? "machine_attested" : "asserted"
  }

  export function windowsPolicyScript(): string {
    return WINDOWS_POLICY_SCRIPT
  }

  export function cliRoot(mode: MachineMode, workDir: string): string {
    return mode === "sudo" ? LINUX_CLI_ROOT : join(workDir, "machine-profile")
  }

  export function cliEnvironment(root: string, platform: NodeJS.Platform): Record<string, string> {
    const dirs: Record<string, string> =
      platform === "win32"
        ? { USERPROFILE: join(root, "home"), LOCALAPPDATA: join(root, "localappdata"), APPDATA: join(root, "appdata") }
        : { HOME: join(root, "home"), XDG_DATA_HOME: join(root, "data"), XDG_CONFIG_HOME: join(root, "config") }
    return {
      ...dirs,
      ELLMGATE_TEST_HOME: join(root, "home"),
      ELLMGATE_INSECURE_TEST_STORAGE_KEY_DIR: join(root, "keys"),
      ELLMGATE_REQUIRE_INSECURE_TEST_STORAGE: "1",
      NODE_ENV: "test",
    }
  }

  export async function prepareCliRoot(mode: MachineMode, root: string): Promise<void> {
    if (mode === "elevated") {
      mkdirSync(root, { recursive: true })
      return
    }
    await mustRun(
      ["sudo", "-n", "install", "-d", "-m", "0700", "-o", "root", "-g", "root", root],
      Processes.baseEnv(),
      "creating the root engine profile",
    )
  }

  function cli(mode: MachineMode, binary: string, args: readonly string[], env: Record<string, string>): string[] {
    assertCleanEnv(env)
    if (mode === "elevated") return [binary, ...args]
    return [
      "sudo",
      "-n",
      "env",
      "-i",
      ...Object.entries(env).map(([name, value]) => `${name}=${value}`),
      binary,
      ...args,
    ]
  }

  export function enrolCommand(input: {
    readonly mode: MachineMode
    readonly binary: string
    readonly tokenFile: string
    readonly requireMak: boolean
    readonly env: Record<string, string>
  }): string[] {
    const args = [
      "enroll",
      "--machine",
      "--token-file",
      input.tokenFile,
      "--json",
      ...(input.requireMak ? ["--require-mak"] : []),
    ]
    return cli(input.mode, input.binary, args, input.env)
  }

  export function statusCommand(input: {
    readonly mode: MachineMode
    readonly binary: string
    readonly env: Record<string, string>
  }): string[] {
    return cli(input.mode, input.binary, ["enrollment", "status", "--machine", "--json"], input.env)
  }

  export function parseCliJson(text: string): Record<string, unknown> | null {
    const lines = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith("{"))
    for (const line of lines.reverse()) {
      try {
        const value = JSON.parse(line) as unknown
        if (typeof value === "object" && value !== null && !Array.isArray(value))
          return value as Record<string, unknown>
      } catch {
        continue
      }
    }
    try {
      const whole = JSON.parse(text.trim()) as unknown
      return typeof whole === "object" && whole !== null && !Array.isArray(whole)
        ? (whole as Record<string, unknown>)
        : null
    } catch {
      return null
    }
  }

  export async function installPolicy(input: {
    readonly mode: MachineMode
    readonly workDir: string
    readonly policy: ReturnType<typeof policyDocument>
  }): Promise<void> {
    const env = Processes.baseEnv()
    if (input.mode === "sudo") {
      const staged = join(input.workDir, "enrollment.json")
      writeFileSync(staged, JSON.stringify(input.policy), { mode: 0o644 })
      await mustRun(
        ["sudo", "-n", "install", "-d", "-m", "0755", "-o", "root", "-g", "root", LINUX_MACHINE_DIR],
        env,
        "creating the machine directory",
      )
      await mustRun(
        [
          "sudo",
          "-n",
          "install",
          "-m",
          "0644",
          "-o",
          "root",
          "-g",
          "root",
          staged,
          `${LINUX_MACHINE_DIR}/enrollment.json`,
        ],
        env,
        "installing the machine policy",
      )
      rmSync(staged, { force: true })
      return
    }
    await mustRun(
      ["powershell", "-NoProfile", "-NonInteractive", "-Command", WINDOWS_POLICY_SCRIPT],
      {
        ...env,
        CONFORMANCE_POLICY_CONSOLE_URL: input.policy.consoleUrl,
        CONFORMANCE_POLICY_DEPLOYMENT_ID: input.policy.expectedDeploymentId,
        CONFORMANCE_POLICY_PINNED_KEYS: JSON.stringify(input.policy.pinnedKeys),
      },
      "writing the machine policy key",
    )
    const ellmgate = join(process.env.ProgramData ?? "C:\\ProgramData", "Ellmgate")
    for (const dir of [ellmgate, join(ellmgate, "Machine")]) {
      mkdirSync(dir, { recursive: true })
      await mustRun(
        [
          "icacls",
          dir,
          "/inheritance:r",
          "/grant:r",
          `${SYSTEM_SID}:(OI)(CI)F`,
          `${ADMINISTRATORS_SID}:(OI)(CI)F`,
          `${USERS_SID}:(OI)(CI)RX`,
        ],
        env,
        "protecting the machine directory",
      )
      await mustRun(["icacls", dir, "/setowner", ADMINISTRATORS_SID], env, "setting the machine directory owner")
    }
  }

  export async function writeTokenFile(input: {
    readonly mode: MachineMode
    readonly workDir: string
    readonly token: string
  }): Promise<string> {
    const env = Processes.baseEnv()
    const dir = join(input.workDir, "machine-token")
    if (input.mode === "sudo") {
      const staged = join(input.workDir, "token.staged")
      writeFileSync(staged, `${input.token}\n`, { mode: 0o600 })
      try {
        await mustRun(
          ["sudo", "-n", "install", "-d", "-m", "0700", "-o", "root", "-g", "root", dir],
          env,
          "creating the token directory",
        )
        await mustRun(
          ["sudo", "-n", "install", "-m", "0600", "-o", "root", "-g", "root", staged, join(dir, "token")],
          env,
          "placing the token file",
        )
      } finally {
        rmSync(staged, { force: true })
      }
      return join(dir, "token")
    }
    mkdirSync(dir, { recursive: true })
    const path = join(dir, "token.txt")
    writeFileSync(path, `${input.token}\n`)
    await mustRun(
      ["icacls", path, "/inheritance:r", "/grant:r", `${SYSTEM_SID}:F`, `${ADMINISTRATORS_SID}:F`],
      env,
      "protecting the token file",
    )
    await mustRun(["icacls", path, "/setowner", ADMINISTRATORS_SID], env, "setting the token file owner")
    return path
  }

  export async function runCli(command: readonly string[], env: Record<string, string>): Promise<CliResult> {
    const result = await Processes.run(command, { ...Processes.baseEnv(), ...env }, { timeoutMs: 180_000 })
    return { code: result.code, json: parseCliJson(result.stdout), stderr: result.stderr.slice(0, 2000) }
  }
}
