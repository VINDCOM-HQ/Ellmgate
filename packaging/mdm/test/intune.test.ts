import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import {
  createScratchDirSync,
  removeScratchDirSync,
  type ScratchDir,
} from "../../../packages/platform-core/src/testing/scratch-dir"
import { MDM_ROOT, readText } from "./contract"

const DETECT = path.join(MDM_ROOT, "windows/intune/Detect-EllmgateAttestation.ps1")
const REMEDIATE = path.join(MDM_ROOT, "windows/intune/Remediate-EllmgateAttestation.ps1")
const SCRIPTS = [DETECT, REMEDIATE]
const MAX_INTUNE_OUTPUT = 2048
const DOCUMENTED_EXIT_CODES = [3, 5, 6, 7, 8, 9, 10, 11, 12, 77, 42]
const SCRIPT_RUN_BUDGET_MS = 5_000
const RUNS_PER_DETECT_CASE = 6

setDefaultTimeout(RUNS_PER_DETECT_CASE * SCRIPT_RUN_BUDGET_MS)
const ENROLLMENT_ID = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"

const SHELLS = [
  ...(Bun.which("pwsh") ? [{ name: "pwsh", path: Bun.which("pwsh") as string }] : []),
  ...(process.platform === "win32" && Bun.which("powershell")
    ? [{ name: "Windows PowerShell", path: Bun.which("powershell") as string }]
    : []),
]

const STUB = String.raw`$config = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'config.json') | ConvertFrom-Json
Add-Content -LiteralPath (Join-Path $PSScriptRoot 'calls.log') -Value ($args -join ' ')
if ($args[1] -eq 'status') {
  [Console]::Error.WriteLine('engine diagnostics on stderr')
  Write-Output $config.status
  exit [int]$config.statusExit
}
if ($args[1] -eq 'attest') {
  $counter = Join-Path $PSScriptRoot 'attempts.txt'
  $attempt = 0
  if (Test-Path -LiteralPath $counter) { $attempt = [int](Get-Content -LiteralPath $counter) }
  Set-Content -LiteralPath $counter -Value ($attempt + 1)
  $reply = $config.attest[$attempt]
  [Console]::Error.WriteLine('engine diagnostics on stderr')
  if ($reply.stdout) { Write-Output $reply.stdout }
  exit [int]$reply.exit
}
exit 2
`

interface StubConfig {
  readonly status?: unknown
  readonly statusText?: string
  readonly statusExit?: number
  readonly attest?: ReadonlyArray<{ readonly exit: number; readonly stdout?: unknown }>
}

interface Run {
  readonly exitCode: number
  readonly stdout: string
  readonly calls: readonly string[]
}

function quote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

function machineStatus(machine: Record<string, unknown>, state = "enrolled") {
  return { state, consoleHost: "console.example.com", enrollmentId: ENROLLMENT_ID, source: "mdm", machine }
}

const REGISTERED = machineStatus({
  deviceKey: "present",
  attestation: { state: "registered", protection: "tpm" },
  userKeys: "present",
})

describe.each(SHELLS)("$name", ({ path: shell }) => {
  let scratch: ScratchDir | undefined

  beforeEach(() => {
    scratch = createScratchDirSync("ellmgate-intune")
  })

  afterEach(() => {
    removeScratchDirSync(scratch)
    scratch = undefined
  })

  function scratchPath(): string {
    if (!scratch) throw new Error("no scratch directory")
    return scratch.path
  }

  function stub(config: StubConfig): string {
    const directory = scratchPath()
    for (const file of ["calls.log", "attempts.txt"]) rmSync(path.join(directory, file), { force: true })
    const cli = path.join(directory, "ellmgate-engine-stub.ps1")
    const serialised = {
      status: config.statusText ?? JSON.stringify(config.status ?? REGISTERED),
      statusExit: config.statusExit ?? 0,
      attest: (config.attest ?? []).map((reply) => ({
        exit: reply.exit,
        stdout: reply.stdout === undefined ? "" : JSON.stringify(reply.stdout),
      })),
    }
    writeFileSync(path.join(directory, "config.json"), JSON.stringify(serialised))
    writeFileSync(cli, STUB)
    return cli
  }

  function run(script: string, parameters: Record<string, string>): Run {
    const directory = scratchPath()
    const named = Object.entries(parameters)
      .map(([name, value]) => `-${name} ${value}`)
      .join(" ")
    const command = `& ${quote(script)} ${named}; exit $LASTEXITCODE`
    const result = Bun.spawnSync(
      [shell, "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command],
      { cwd: directory, env: { ...process.env, ELLMGATE_CLI: "" } },
    )
    let calls: string[] = []
    try {
      calls = readFileSync(path.join(directory, "calls.log"), "utf8")
        .split(/\r?\n/)
        .filter((line) => line !== "")
    } catch {
      calls = []
    }
    return { exitCode: result.exitCode ?? -1, stdout: result.stdout.toString().trim(), calls }
  }

  describe("Detect-EllmgateAttestation.ps1", () => {
    it("is compliant exactly when the attestation key is registered and the device key is present", () => {
      const result = run(DETECT, { Cli: quote(stub({ status: REGISTERED })) })
      expect(result.exitCode).toBe(0)
      expect(result.stdout).toBe("Ellmgate attestation: compliant (registered, tpm)")
      expect(result.calls).toEqual(["enrollment status --machine --json"])
    })

    it.each([
      ["no attestation key", { deviceKey: "present", attestation: { state: "none" }, userKeys: "present" }],
      [
        "a pending registration",
        { deviceKey: "present", attestation: { state: "pending", protection: "tpm" }, userKeys: "present" },
      ],
      [
        "a device key that cannot be read",
        { deviceKey: "unavailable", attestation: { state: "registered", protection: "tpm" }, userKeys: "present" },
      ],
      [
        "an enrolment from before device keys",
        { deviceKey: "absent", attestation: { state: "none" }, userKeys: "absent" },
      ],
    ])("reports an issue for %s", (_name, machine) => {
      const result = run(DETECT, { Cli: quote(stub({ status: machineStatus(machine) })) })
      expect(result.exitCode).toBe(1)
      expect(result.stdout).toStartWith("Ellmgate attestation: not compliant (")
      expect(result.stdout).toContain(`attestation=${machine.attestation.state}`)
      expect(result.stdout).toContain(`deviceKey=${machine.deviceKey}`)
    })

    it.each([
      ["an engine without the machine status", { statusText: JSON.stringify({ state: "enrolled" }) }],
      ["a status that is not JSON", { statusText: "not json" }],
      ["a failing status command", { statusExit: 6 }],
    ])("reports an issue for %s", (_name, config: StubConfig) => {
      const result = run(DETECT, { Cli: quote(stub(config)) })
      expect(result.exitCode).toBe(1)
      expect(result.stdout).toStartWith("Ellmgate attestation: not compliant")
    })

    it("reports an issue when the engine is not installed", () => {
      const result = run(DETECT, { Cli: quote(path.join(scratchPath(), "missing.exe")) })
      expect(result.exitCode).toBe(1)
      expect(result.stdout).toBe("Ellmgate attestation: not compliant (the Ellmgate engine is not installed)")
      expect(result.calls).toEqual([])
    })

    it("returns a value with exit code 0 for a Configuration Manager compliance rule", () => {
      const compliant = run(DETECT, { Cli: quote(stub({ status: REGISTERED })), Platform: "ConfigMgr" })
      expect(compliant).toMatchObject({ exitCode: 0, stdout: "Compliant" })
      const pending = machineStatus({ deviceKey: "present", attestation: { state: "none" }, userKeys: "present" })
      const issue = run(DETECT, { Cli: quote(stub({ status: pending })), Platform: "ConfigMgr" })
      expect(issue.exitCode).toBe(0)
      expect(issue.stdout).toStartWith("NonCompliant: ")
    })
  })

  describe("Remediate-EllmgateAttestation.ps1", () => {
    it("attests the machine once and reports the protection", () => {
      const result = run(REMEDIATE, {
        Cli: quote(stub({ attest: [{ exit: 0, stdout: { ...REGISTERED, attestation: "tpm" } }] })),
      })
      expect(result.exitCode).toBe(0)
      expect(result.calls).toEqual(["enrollment attest --machine --json"])
      expect(result.stdout).toBe("Ellmgate attestation: the machine attestation key is registered (tpm).")
    })

    it("passes --require-tpm when configured", () => {
      const result = run(REMEDIATE, {
        Cli: quote(stub({ attest: [{ exit: 11 }] })),
        RequireTpm: "$true",
      })
      expect(result.exitCode).toBe(11)
      expect(result.calls).toEqual(["enrollment attest --machine --require-tpm --json"])
      expect(result.stdout).toContain("no usable TPM")
    })

    it("retries once with --replace after an accepted key could not be recorded", () => {
      const recovered = run(REMEDIATE, {
        Cli: quote(stub({ attest: [{ exit: 13 }, { exit: 0, stdout: { ...REGISTERED, attestation: "software" } }] })),
      })
      expect(recovered.exitCode).toBe(0)
      expect(recovered.calls).toEqual([
        "enrollment attest --machine --json",
        "enrollment attest --machine --replace --json",
      ])
      expect(recovered.stdout).toContain("(software)")
      const stuck = run(REMEDIATE, { Cli: quote(stub({ attest: [{ exit: 13 }, { exit: 13 }, { exit: 0 }] })) })
      expect(stuck.exitCode).toBe(13)
      expect(stuck.calls).toHaveLength(2)
    })

    it("leaves a lost console answer to the next cycle without replacing the key", () => {
      const result = run(REMEDIATE, { Cli: quote(stub({ attest: [{ exit: 14 }, { exit: 0 }] })) })
      expect(result.exitCode).toBe(14)
      expect(result.calls).toEqual(["enrollment attest --machine --json"])
      expect(result.stdout).toContain("next remediation run finishes the registration")
    })

    it(
      "maps every documented exit code to its own message and keeps the code",
      () => {
        const messages = new Map<number, string>()
        for (const code of DOCUMENTED_EXIT_CODES) {
          const result = run(REMEDIATE, { Cli: quote(stub({ attest: [{ exit: code }] })) })
          expect(result.exitCode, String(code)).toBe(code)
          expect(result.calls).toHaveLength(1)
          expect(result.stdout.length).toBeLessThanOrEqual(MAX_INTUNE_OUTPUT)
          messages.set(code, result.stdout)
        }
        expect(new Set(messages.values()).size).toBe(messages.size)
        expect(messages.get(12)).toContain("enrol the machine again")
        expect(messages.get(5)).toContain("ellmgate-engine.exe enrollment attest --machine --replace")
        expect(messages.get(77)).toContain("SYSTEM")
        expect(messages.get(42)).toContain("exit code 42")
      },
      DOCUMENTED_EXIT_CODES.length * SCRIPT_RUN_BUDGET_MS,
    )

    it("does not run anything when the engine is not installed", () => {
      const result = run(REMEDIATE, { Cli: quote(path.join(scratchPath(), "missing.exe")) })
      expect(result.exitCode).toBe(1)
      expect(result.stdout).toContain("not installed")
      expect(result.calls).toEqual([])
    })

    it("throws for Configuration Manager so a failed remediation is reported", () => {
      const failed = run(REMEDIATE, { Cli: quote(stub({ attest: [{ exit: 12 }] })), Platform: "ConfigMgr" })
      expect(failed.exitCode).not.toBe(0)
      const succeeded = run(REMEDIATE, {
        Cli: quote(stub({ attest: [{ exit: 0, stdout: { ...REGISTERED, attestation: "already" } }] })),
        Platform: "ConfigMgr",
      })
      expect(succeeded.exitCode).toBe(0)
      expect(succeeded.stdout).toContain("(already)")
    })
  })

  describe("both scripts", () => {
    it("parse without errors", () => {
      for (const script of SCRIPTS) {
        const command = `$errors = $null; [void][System.Management.Automation.Language.Parser]::ParseFile(${quote(script)}, [ref]$null, [ref]$errors); if ($errors.Count -gt 0) { $errors | ForEach-Object { $_.Message }; exit 1 }; exit 0`
        const result = Bun.spawnSync([shell, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command])
        expect(result.stdout.toString(), script).toBe("")
        expect(result.exitCode, script).toBe(0)
      }
    })
  })
})

describe("Intune remediation scripts", () => {
  it("are UTF-8 without a byte order mark, unsigned and comment-free", async () => {
    for (const script of SCRIPTS) {
      const bytes = new Uint8Array(await Bun.file(script).arrayBuffer())
      expect([...bytes.slice(0, 3)], script).not.toEqual([0xef, 0xbb, 0xbf])
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
      expect(text, script).not.toContain("SIG # Begin signature block")
      expect(
        text.split(/\r?\n/).filter((line) => /^\s*#/.test(line) || line.includes("<#")),
        script,
      ).toEqual([])
    }
  })

  it("only ever run the documented engine commands and never handle a token", async () => {
    const detect = await readText("packaging/mdm/windows/intune/Detect-EllmgateAttestation.ps1")
    const remediate = await readText("packaging/mdm/windows/intune/Remediate-EllmgateAttestation.ps1")
    for (const text of [detect, remediate]) {
      expect(text.toLowerCase()).not.toContain("egt_")
      expect(text).not.toMatch(/token/i)
      expect(text).toContain("'Ellmgate\\ellmgate-engine.exe'")
      expect(text).not.toMatch(/Invoke-Expression|iex\s|Start-Process/)
    }
    expect(detect).toContain("'enrollment', 'status', '--machine', '--json'")
    expect(detect).not.toContain("'attest'")
    expect(remediate).toContain("'enrollment', 'attest', '--machine'")
    expect(remediate).not.toContain("unenroll")
  })
})

describe.skipIf(SHELLS.length > 0)("PowerShell", () => {
  it("is not installed, so the script runs were skipped", () => {
    expect(SHELLS).toEqual([])
  })
})
