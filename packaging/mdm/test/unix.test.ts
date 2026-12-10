import { describe, expect, it } from "bun:test"
import { existsSync, writeFileSync } from "node:fs"
import path from "node:path"
import { createScratchDirSync, removeScratchDirSync } from "../../../packages/platform-core/src/testing/scratch-dir"
import {
  ENGINE_CLI,
  EnrollmentLifecycle,
  MDM_ROOT,
  engineDocument,
  loadContract,
  parsePolicy,
  readText,
  type MdmContract,
  type NativeValue,
} from "./contract"
import { dictOf, parsePlist, stringOf, type PlistValue } from "./plist"

const HELPER = path.join(MDM_ROOT, "common/ellmgate-enrollment-policy.sh")
const SHELL_SCRIPTS = [
  "common/ellmgate-enrollment-policy.sh",
  "macos/lint-mobileconfig.sh",
  "macos/jamf/extension-attribute-enrollment-state.sh",
  "macos/jamf/decommission.sh",
  "macos/jamf/user-keys.sh",
]
const EXAMPLE_KEY = "k1_i0AcqmKP3IJDfwws:7oyJqESFKdRpNQ3gCWCgbcP_MYvjjSZ3agiUTuSy6kU"
const SECOND_KEY = "k1_EO603hTKMqCGQ5hT:Ql0Lz-Zz--KlktwNRtI4Zc07R-fNaphmFNp48EMqVHA"
const shell = Bun.which("sh")
const shellcheck = Bun.which("shellcheck")

function managedValues(contract: MdmContract, settings: ReadonlyMap<string, PlistValue>): Map<string, NativeValue> {
  const names = new Set(contract.values.map((entry) => entry.name))
  const entries = [...settings].filter(([name]) => names.has(name))
  return new Map<string, NativeValue>(
    entries.map(([name, value]): [string, NativeValue] => {
      const entry = contract.values.find((candidate) => candidate.name === name)
      expect(value.kind as string, name).toBe(entry?.plistType ?? "missing")
      if (value.kind === "boolean") return [name, { kind: "number", value: value.value ? 1 : 0 }]
      return [name, { kind: "text", value: stringOf(value) }]
    }),
  )
}

function expectValidPolicy(document: unknown) {
  const parsed = parsePolicy(document)
  expect(parsed.success).toBe(true)
  return parsed.success ? parsed.data : undefined
}

function runHelper(env: Record<string, string>, ...args: string[]) {
  return Bun.spawnSync([shell ?? "sh", HELPER, ...args], { env: { PATH: process.env.PATH ?? "", ...env } })
}

describe("macOS configuration profile", () => {
  it("is a system-scoped profile whose payload is the engine's managed preference domain", async () => {
    const contract = await loadContract()
    const profile = dictOf(parsePlist(await readText("packaging/mdm/macos/com.ellmgate.enrollment.mobileconfig")))
    expect(stringOf(profile.get("PayloadType"))).toBe("Configuration")
    expect(stringOf(profile.get("PayloadScope"))).toBe("System")
    const content = profile.get("PayloadContent")
    expect(content?.kind).toBe("array")
    const payloads = content?.kind === "array" ? content.value.map(dictOf) : []
    expect(payloads).toHaveLength(1)
    const payload = payloads[0] as ReadonlyMap<string, PlistValue>
    expect(stringOf(payload.get("PayloadType"))).toBe(contract.preferenceDomain)
    const uuids = [profile, payload].map((dict) => stringOf(dict.get("PayloadUUID")))
    for (const uuid of uuids) expect(uuid).toMatch(/^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/)
    expect(new Set(uuids).size).toBe(2)
    const settings = [...payload.keys()].filter((key) => !key.startsWith("Payload"))
    expect(settings.sort()).toEqual(contract.values.map((entry) => entry.name).sort())
    expectValidPolicy(engineDocument(contract, managedValues(contract, payload)))
  })

  it("matches the Jamf custom settings plist value for value", async () => {
    const contract = await loadContract()
    const profile = dictOf(parsePlist(await readText("packaging/mdm/macos/com.ellmgate.enrollment.mobileconfig")))
    const content = profile.get("PayloadContent")
    const payload = content?.kind === "array" ? dictOf(content.value[0]) : new Map<string, PlistValue>()
    const jamf = dictOf(parsePlist(await readText("packaging/mdm/macos/jamf/com.ellmgate.enrollment.plist")))
    expect([...jamf.keys()].sort()).toEqual(contract.values.map((entry) => entry.name).sort())
    expect(engineDocument(contract, managedValues(contract, jamf))).toEqual(
      engineDocument(contract, managedValues(contract, payload)),
    )
  })

  it("never carries a token", async () => {
    for (const file of ["macos/com.ellmgate.enrollment.mobileconfig", "macos/jamf/com.ellmgate.enrollment.plist"]) {
      const text = await readText(`packaging/mdm/${file}`)
      expect(text.toLowerCase()).not.toContain("egt_")
      expect(text).not.toMatch(/<key>\s*token\s*<\/key>/i)
    }
  })
})

describe("root-owned enrollment.json templates", () => {
  it("parse as the shared EnrollmentPolicy and agree with the managed profile", async () => {
    const contract = await loadContract()
    const profile = dictOf(parsePlist(await readText("packaging/mdm/macos/com.ellmgate.enrollment.mobileconfig")))
    const content = profile.get("PayloadContent")
    const payload = content?.kind === "array" ? dictOf(content.value[0]) : new Map<string, PlistValue>()
    const fromProfile = expectValidPolicy(engineDocument(contract, managedValues(contract, payload)))
    for (const file of ["linux/enrollment.json", "macos/enrollment.json"]) {
      const text = await readText(`packaging/mdm/${file}`)
      const parsed = EnrollmentLifecycle.parseDocument(EnrollmentLifecycle.Policy, text)
      expect(parsed, file).toEqual({ success: true, data: fromProfile as EnrollmentLifecycle.Policy })
    }
  })
})

describe.skipIf(!shell)("enrolment policy helper", () => {
  it("renders the seed example to a policy equal to the template", async () => {
    const result = runHelper({}, "render", "--from-file", path.join(MDM_ROOT, "macos/enrollment-policy.conf.example"))
    expect(result.exitCode).toBe(0)
    const rendered = EnrollmentLifecycle.parseDocument(EnrollmentLifecycle.Policy, result.stdout.toString())
    const template = EnrollmentLifecycle.parseDocument(
      EnrollmentLifecycle.Policy,
      await readText("packaging/mdm/linux/enrollment.json"),
    )
    expect(rendered.success).toBe(true)
    expect(rendered).toEqual(template)
  })

  it("renders environment values to a schema-valid policy with defaults left to the engine", () => {
    const minimal = runHelper({ ELLMGATE_CONSOLE_URL: "https://ellmgate.example.com/" }, "render")
    expect(minimal.exitCode).toBe(0)
    expect(JSON.parse(minimal.stdout.toString())).toEqual({ consoleUrl: "https://ellmgate.example.com/" })
    const full = runHelper(
      {
        ELLMGATE_CONSOLE_URL: "https://ellmgate.example.com:8443/console",
        ELLMGATE_DEPLOYMENT_ID: "11111111-1111-4111-8111-111111111111",
        ELLMGATE_PINNED_KEYS: `${EXAMPLE_KEY},${SECOND_KEY}`,
        ELLMGATE_ALLOW_USER_ENROLLMENT: "1",
        ELLMGATE_ALLOW_USER_UNENROLL: "no",
      },
      "render",
    )
    expect(full.exitCode).toBe(0)
    const rendered: unknown = JSON.parse(full.stdout.toString())
    expect(rendered).not.toHaveProperty("allowUserUnenroll")
    const policy = expectValidPolicy(rendered)
    expect(policy?.pinnedKeys).toHaveLength(2)
    expect(policy?.allowUserEnrollment).toBe(true)
  })

  it("accepts a seed file that still sets the retired user unenrolment flag and leaves it out of the policy", async () => {
    const seed = path.join(MDM_ROOT, "test", `.seed-retired-${process.pid}.conf`)
    await Bun.write(seed, "ELLMGATE_CONSOLE_URL=https://ellmgate.example.com\nELLMGATE_ALLOW_USER_UNENROLL=false\n")
    try {
      const result = runHelper({}, "render", "--from-file", seed)
      expect(result.exitCode).toBe(0)
      expect(JSON.parse(result.stdout.toString())).toEqual({ consoleUrl: "https://ellmgate.example.com" })
    } finally {
      await Bun.file(seed).delete()
    }
  })

  it("renders the proxy, bypass list and trusted authorities into the policy", async () => {
    const seed = await readText("packaging/mdm/macos/enrollment-policy.conf.example")
    const certificates = seed.split(/\r?\n/).find((line) => line.startsWith("ELLMGATE_TRUSTED_CA_CERTIFICATES="))
    const result = runHelper(
      {
        ELLMGATE_CONSOLE_URL: "https://ellmgate.example.com",
        ELLMGATE_PROXY_URL: "http://proxy.corp.example:3128",
        ELLMGATE_PROXY_BYPASS: "corp.example,10.0.0.0/8,<local>",
        ELLMGATE_TRUSTED_CA_CERTIFICATES: certificates?.slice("ELLMGATE_TRUSTED_CA_CERTIFICATES=".length) ?? "",
      },
      "render",
    )
    expect(result.exitCode).toBe(0)
    const policy = expectValidPolicy(JSON.parse(result.stdout.toString()))
    expect(policy?.proxyUrl).toBe("http://proxy.corp.example:3128")
    expect(policy?.proxyBypass).toEqual(["corp.example", "10.0.0.0/8", "<local>"])
    expect(policy?.trustedCaCertificates).toHaveLength(1)
  })

  it.each([
    ["missing console url", {}],
    ["http console url", { ELLMGATE_CONSOLE_URL: "http://ellmgate.example.com" }],
    ["token in console url", { ELLMGATE_CONSOLE_URL: "https://ellmgate.example.com/egt_abc.def" }],
    ["credentials in console url", { ELLMGATE_CONSOLE_URL: "https://admin@ellmgate.example.com" }],
    ["query in console url", { ELLMGATE_CONSOLE_URL: "https://ellmgate.example.com/?a=b" }],
    ["quote injection", { ELLMGATE_CONSOLE_URL: 'https://ellmgate.example.com/","token":"x' }],
    ["newline injection", { ELLMGATE_CONSOLE_URL: "https://ellmgate.example.com\nhttps://evil.example" }],
    ["uppercase deployment id", { ELLMGATE_DEPLOYMENT_ID: "11111111-1111-4111-8111-11111111111A" }],
    ["malformed pinned key", { ELLMGATE_PINNED_KEYS: "k1_short:abc" }],
    ["duplicate pinned key ids", { ELLMGATE_PINNED_KEYS: `${EXAMPLE_KEY},${EXAMPLE_KEY}` }],
    [
      "too many pinned keys",
      { ELLMGATE_PINNED_KEYS: [EXAMPLE_KEY, SECOND_KEY, EXAMPLE_KEY, SECOND_KEY, EXAMPLE_KEY].join(",") },
    ],
    ["trailing comma in pinned keys", { ELLMGATE_PINNED_KEYS: `${EXAMPLE_KEY},` }],
    ["non-boolean flag", { ELLMGATE_ALLOW_USER_ENROLLMENT: "maybe" }],
    ["credentials in proxy url", { ELLMGATE_PROXY_URL: "http://user:pw@proxy.corp.example:3128" }],
    ["socks proxy url", { ELLMGATE_PROXY_URL: "socks5://proxy.corp.example:1080" }],
    ["path in proxy url", { ELLMGATE_PROXY_URL: "http://proxy.corp.example/proxy.pac" }],
    ["quote injection in bypass list", { ELLMGATE_PROXY_BYPASS: 'corp.example","token":"x' }],
    ["token in bypass list", { ELLMGATE_PROXY_BYPASS: "egt_abc.def" }],
    ["trusted authority that is not pem", { ELLMGATE_TRUSTED_CA_CERTIFICATES: '["hello"]' }],
    ["trusted authority injection", { ELLMGATE_TRUSTED_CA_CERTIFICATES: '[],"token":"x"' }],
  ])("refuses %s", (_name, values: Record<string, string>) => {
    const env =
      "ELLMGATE_CONSOLE_URL" in values || Object.keys(values).length === 0
        ? values
        : { ELLMGATE_CONSOLE_URL: "https://ellmgate.example.com", ...values }
    const result = runHelper(env, "render")
    expect(result.exitCode).not.toBe(0)
    expect(result.stdout.toString()).toBe("")
  })

  it("refuses a seed file with unsupported lines such as a token", async () => {
    const seed = path.join(MDM_ROOT, "test", `.seed-${process.pid}.conf`)
    await Bun.write(seed, "ELLMGATE_CONSOLE_URL=https://ellmgate.example.com\nELLMGATE_TOKEN=egt_a.b\n")
    try {
      const result = runHelper({}, "render", "--from-file", seed)
      expect(result.exitCode).not.toBe(0)
    } finally {
      await Bun.file(seed).delete()
    }
  })

  it("offers the optional machine user-keys step through the installed engine", async () => {
    const helper = await readText("packaging/mdm/common/ellmgate-enrollment-policy.sh")
    expect(helper).toContain('"$cli" enrollment user-keys --machine')
    const usage = runHelper({}, "user-keys")
    expect(usage.exitCode).toBe(2)
    expect(usage.stderr.toString()).toContain("ellmgate-enrollment-policy.sh user-keys CLI")
    expect(runHelper({}, "user-keys", "/a", "/b").exitCode).toBe(2)
  })

  it("checks the machine status for configuration management through the installed engine", async () => {
    const helper = await readText("packaging/mdm/common/ellmgate-enrollment-policy.sh")
    expect(helper).toContain('"$cli" enrollment status --machine --json')
    const usage = runHelper({}, "check")
    expect(usage.exitCode).toBe(2)
    expect(usage.stderr.toString()).toContain("ellmgate-enrollment-policy.sh check CLI enrolled|user-keys")
    expect(runHelper({}, "check", "/usr/bin/ellmgate-engine").exitCode).toBe(2)
    expect(runHelper({}, "check", "/usr/bin/ellmgate-engine", "attested").exitCode).toBe(2)
    if (process.getuid?.() !== 0) {
      const refused = runHelper({}, "check", "/usr/bin/ellmgate-engine", "enrolled")
      expect(refused.exitCode).toBe(1)
      expect(refused.stderr.toString()).toContain("must run as root")
    }
  })

  it("parses every shell script", () => {
    for (const script of SHELL_SCRIPTS) {
      const result = Bun.spawnSync([shell ?? "sh", "-n", path.join(MDM_ROOT, script)])
      expect(result.exitCode, script).toBe(0)
    }
  })
})

describe.skipIf(!shellcheck)("shellcheck", () => {
  it("passes for every shell script", () => {
    const result = Bun.spawnSync([
      shellcheck ?? "shellcheck",
      "--shell=sh",
      ...SHELL_SCRIPTS.map((s) => path.join(MDM_ROOT, s)),
    ])
    expect(result.stdout.toString() + result.stderr.toString()).toBe("")
    expect(result.exitCode).toBe(0)
  })
})

describe("macOS decommission", () => {
  it("stops and removes every Ellmgate LaunchDaemon before the machine is unenrolled", async () => {
    const text = await readText("packaging/mdm/macos/jamf/decommission.sh")
    expect(text).toContain('"$LAUNCH_DAEMONS"/ai.vindcom.ellmgate.*.plist')
    expect(text).toContain('launchctl bootout "system/$label"')
    expect(text).toContain('rm -f "$daemon"')
    expect(text.indexOf("launchctl bootout")).toBeLessThan(text.indexOf("unenroll --machine"))
  })
})

describe("Ellmgate CLI defaults", () => {
  it("point every script at the installed ellmgate-engine binary", async () => {
    for (const script of ["linux/deb/postinst", "linux/deb/prerm", "linux/rpm/post.sh", "linux/rpm/preun.sh"]) {
      expect(await readText(`packaging/${script}`), script).toContain(`CLI=${ENGINE_CLI.linux}`)
    }
    for (const script of [
      "macos/jamf/decommission.sh",
      "macos/jamf/extension-attribute-enrollment-state.sh",
      "macos/jamf/user-keys.sh",
    ]) {
      expect(await readText(`packaging/mdm/${script}`), script).toContain(`CLI=\${ELLMGATE_CLI:-${ENGINE_CLI.macos}}`)
    }
    for (const script of SHELL_SCRIPTS) {
      const text = await readText(`packaging/mdm/${script}`)
      expect(text, script).not.toContain("/usr/bin/ellmgate}")
      expect(text, script).not.toContain("/usr/local/lib/ellmgate/ellmgate}")
    }
  })
})

const SALT_STATES = ["init", "policy", "enrol", "user-keys"] as const
const SALT_HELPER = "/usr/lib/ellmgate/ellmgate-enrollment-policy"
const JINJA_EXPRESSION = /\{\{[^{}]*\}\}/g
const PILLAR_LOOKUP = /^\{\{ salt\['pillar\.get'\]\('ellmgate:[a-z_:]+'(, '[^']*')?\) \| yaml_dquote \}\}$/

type SaltDocument = Record<string, unknown>
type Settings = Record<string, unknown>

async function saltState(name: (typeof SALT_STATES)[number]) {
  const text = await readText(`packaging/mdm/linux/salt/ellmgate/${name}.sls`)
  expect(text, name).not.toContain("{%")
  const rendered = text.replace(JINJA_EXPRESSION, '"PILLAR"')
  const parsed: unknown = Bun.YAML.parse(rendered)
  expect(typeof parsed, name).toBe("object")
  return { text, document: parsed as SaltDocument }
}

function stateFunctions(document: SaltDocument, module: string): Array<readonly [string, Settings]> {
  return Object.entries(document).flatMap(([id, declaration]) => {
    if (id === "include" || typeof declaration !== "object" || declaration === null) return []
    const body = (declaration as Settings)[module]
    if (!Array.isArray(body)) return []
    const entries = body.filter((entry): entry is Settings => typeof entry === "object" && entry !== null)
    return [[id, Object.assign({}, ...entries) as Settings] as const]
  })
}

function only(document: SaltDocument, module: string): Settings {
  const found = stateFunctions(document, module)
  expect(found).toHaveLength(1)
  return found[0]?.[1] ?? {}
}

function environment(settings: Settings): Settings {
  const env = settings.env
  if (Array.isArray(env)) return Object.assign({}, ...env) as Settings
  return typeof env === "object" && env !== null ? (env as Settings) : {}
}

describe("Salt example states", () => {
  it("parse as YAML once their pillar lookups are rendered, and init includes the others", async () => {
    const { document } = await saltState("init")
    expect(document.include).toEqual(["ellmgate.policy", "ellmgate.enrol", "ellmgate.user-keys"])
    for (const name of SALT_STATES) await saltState(name)
  })

  it("never carry a token, only a pillar reference to a token file path", async () => {
    for (const name of SALT_STATES) {
      const { text } = await saltState(name)
      expect(text.toLowerCase(), name).not.toContain("egt_")
      for (const expression of text.match(JINJA_EXPRESSION) ?? []) expect(expression, name).toMatch(PILLAR_LOOKUP)
    }
    const { text, document } = await saltState("enrol")
    expect(text).toContain("salt['pillar.get']('ellmgate:token_file'")
    expect(environment(only(document, "cmd.run")).ELLMGATE_TOKEN_FILE).toBe("PILLAR")
  })

  it("run every command through the installed enrolment helper as root", async () => {
    let commands = 0
    for (const name of SALT_STATES) {
      const { document } = await saltState(name)
      for (const [id, settings] of stateFunctions(document, "cmd.run")) {
        for (const key of ["name", "unless", "onlyif"]) {
          const values = settings[key] === undefined ? [] : [settings[key]].flat()
          for (const command of values) {
            expect(typeof command, `${id} ${key}`).toBe("string")
            expect(String(command), `${id} ${key}`).toStartWith(`${SALT_HELPER} `)
            commands += 1
          }
        }
        expect(settings.runas ?? "root", id).toBe("root")
      }
    }
    expect(commands).toBeGreaterThanOrEqual(6)
  })

  it("redeem and write the user-keys document only when the machine status says they are needed", async () => {
    const redeem = only((await saltState("enrol")).document, "cmd.run")
    expect(redeem.name).toBe(`${SALT_HELPER} redeem "$ELLMGATE_CLI" "$ELLMGATE_TOKEN_FILE"`)
    expect(redeem.unless).toBe(`${SALT_HELPER} check "$ELLMGATE_CLI" enrolled`)
    const write = only((await saltState("user-keys")).document, "cmd.run")
    expect(write.name).toBe(`${SALT_HELPER} user-keys "$ELLMGATE_CLI"`)
    expect(write.onlyif).toBe(`${SALT_HELPER} check "$ELLMGATE_CLI" enrolled`)
    expect(write.unless).toBe(`${SALT_HELPER} check "$ELLMGATE_CLI" user-keys`)
    for (const settings of [redeem, write]) expect(environment(settings).ELLMGATE_CLI).toBe("PILLAR")
  })

  it("install the root-owned policy with the helper and only when it changed", async () => {
    const { document } = await saltState("policy")
    const policy = only(document, "cmd.run")
    expect(policy.name).toBe(`${SALT_HELPER} install /etc/ellmgate root`)
    expect(policy.unless).toBe(`${SALT_HELPER} render | cmp -s - /etc/ellmgate/enrollment.json`)
    expect(Object.keys(environment(policy)).sort()).toEqual([
      "ELLMGATE_ALLOW_USER_ENROLLMENT",
      "ELLMGATE_CONSOLE_URL",
      "ELLMGATE_DEPLOYMENT_ID",
      "ELLMGATE_PINNED_KEYS",
      "ELLMGATE_PROXY_BYPASS",
      "ELLMGATE_PROXY_URL",
      "ELLMGATE_TRUSTED_CA_CERTIFICATES",
    ])
    expect(only(document, "file.managed")).toMatchObject({
      name: SALT_HELPER,
      user: "root",
      group: "root",
      mode: "0755",
    })
  })
})

describe("Jamf user-keys policy script", () => {
  it("writes the machine user-keys document as root through a root-owned engine", async () => {
    const script = await readText("packaging/mdm/macos/jamf/user-keys.sh")
    expect(script).toContain('"$CLI" enrollment user-keys --machine')
    expect(script).toContain('[ "$(id -u)" -eq 0 ]')
    expect(script).toContain("trusted_cli")
    expect(script.toLowerCase()).not.toContain("egt_")
  })

  it.skipIf(!shell || process.getuid?.() === 0)("refuses to run without root", () => {
    const result = Bun.spawnSync([shell ?? "sh", path.join(MDM_ROOT, "macos/jamf/user-keys.sh")], {
      env: { PATH: process.env.PATH ?? "", ELLMGATE_CLI: "/nonexistent/ellmgate-engine" },
    })
    expect(result.exitCode).toBe(77)
    expect(result.stderr.toString()).toContain("must run as root")
  })
})

describe("Jamf enrolment state extension attribute", () => {
  it("reports the state, the machine device key and the user-keys document from the machine status", async () => {
    const script = await readText("packaging/mdm/macos/jamf/extension-attribute-enrollment-state.sh")
    expect(script).toContain('"$CLI" enrollment status --machine --json')
    for (const keypath of ["state", "machine.deviceKey", "machine.userKeys"]) {
      expect(script).toContain(`/usr/bin/plutil -extract ${keypath} raw -o - -`)
    }
    expect(script).toContain("<result>%s device-key=%s user-keys=%s</result>")
    expect(script).toContain("<result>not-installed-or-untrusted</result>")
  })

  it.skipIf(!shell || !existsSync("/usr/bin/plutil"))("renders a stub engine's status", async () => {
    const scratch = createScratchDirSync("ellmgate-jamf-ea")
    try {
      const cli = path.join(scratch.path, "ellmgate-engine")
      const status = JSON.stringify({
        state: "enrolled",
        machine: { deviceKey: "present", attestation: { state: "unsupported" }, userKeys: "absent" },
      })
      writeFileSync(cli, `#!/bin/sh\nprintf '%s\\n' '${status}'\n`, { mode: 0o755 })
      const result = Bun.spawnSync(
        [shell ?? "sh", path.join(MDM_ROOT, "macos/jamf/extension-attribute-enrollment-state.sh")],
        { env: { PATH: process.env.PATH ?? "", ELLMGATE_CLI: cli } },
      )
      expect(result.stdout.toString().trim()).toBe("<result>enrolled device-key=present user-keys=absent</result>")
    } finally {
      removeScratchDirSync(scratch)
    }
  })
})
