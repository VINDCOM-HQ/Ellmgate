import { describe, expect, it } from "bun:test"
import { PolicyCapabilities } from "./policy-capabilities"
import { Policy } from "./policy"

describe("PolicyCapabilities", () => {
  it("offers every capability the engine enforces, including file changes", () => {
    expect(PolicyCapabilities.CAPABILITIES.map((capability) => capability.id)).toEqual([
      "file_delete",
      "file_write",
      "file_permission",
      "network_outbound",
      "network_listen",
      "process_control",
      "package_install",
      "system_admin",
      "privilege_escalation",
      "arbitrary_code",
      "container_exec",
      "git_destructive",
      "destructive_io",
      "disk_write_bulk",
      "persistence_write",
      "root_delete",
      "credential_store_write",
    ])
  })

  it("names capabilities without any shell in the permission", () => {
    expect(PolicyCapabilities.permissionOf("file_delete")).toBe("capability:file_delete")
    expect(() => PolicyCapabilities.permissionOf("rm")).toThrow()
  })

  it("reads both the capability and the legacy bash category spelling", () => {
    expect(PolicyCapabilities.capabilityOf("capability:file_write")?.label).toBe("File Changes")
    expect(PolicyCapabilities.capabilityOf("bash:file_delete")?.id).toBe("file_delete")
    expect(PolicyCapabilities.capabilityOf("bash")).toBeUndefined()
    expect(PolicyCapabilities.capabilityOf("capability:unknown")).toBeUndefined()
  })

  it("turns a preset into one shell-agnostic rule per capability", () => {
    const readOnly = PolicyCapabilities.PRESETS.find((preset) => preset.id === "read_only")
    const rules = PolicyCapabilities.capabilityRules(readOnly?.capabilities ?? [], "deny")
    expect(rules.map((rule) => rule.permission)).toEqual([
      "capability:file_write",
      "capability:file_delete",
      "capability:file_permission",
      "capability:destructive_io",
      "capability:disk_write_bulk",
      "capability:package_install",
    ])
    for (const rule of rules) {
      expect(Policy.Rule.parse(rule)).toEqual(rule)
      expect(rule.pattern).toBe("*")
      expect(rule.permission.includes("bash")).toBe(false)
    }
  })

  it("keeps every preset on capabilities the engine knows", () => {
    for (const preset of [...PolicyCapabilities.PRESETS, ...PolicyCapabilities.EDIT_PRESETS]) {
      expect(preset.capabilities.every(PolicyCapabilities.isCapability)).toBe(true)
    }
    expect(PolicyCapabilities.PRESETS.map((preset) => preset.id)).toEqual([
      "read_only",
      "block_destructive",
      "block_network",
      "sandbox",
    ])
  })

  it("makes the read-only and approval edit presets cover writes and deletes", () => {
    for (const preset of PolicyCapabilities.EDIT_PRESETS) {
      expect([...preset.capabilities].sort()).toEqual(["file_delete", "file_write"])
    }
    expect(PolicyCapabilities.EDIT_PRESETS.map((preset) => preset.action)).toEqual(["ask", "deny"])
  })

  it("protects a sensitive file group against writes and deletes in every shell and tool", () => {
    const rules = PolicyCapabilities.sensitiveFileRules("env", "deny")
    expect(rules).toEqual([
      { permission: "*", pattern: "*", intent: "write", pathPattern: "*.env", action: "deny" },
      { permission: "*", pattern: "*", intent: "delete", pathPattern: "*.env", action: "deny" },
    ])
    for (const rule of rules) expect(Policy.Rule.parse(rule)).toEqual(rule)
    expect(() => PolicyCapabilities.sensitiveFileRules("nope", "deny")).toThrow()
  })

  it("matches sensitive files wherever they sit, not only at the project root", () => {
    const patterns = Object.fromEntries(
      PolicyCapabilities.SENSITIVE_FILES.map((file) => [file.id, file.pathPattern]),
    )
    expect(patterns.github).toBe("*.github/*")
    expect(patterns.docker).toBe("*Dockerfile*")
  })
})

describe("PolicyCapabilities controls", () => {
  const classIds = new Set(PolicyCapabilities.EXECUTION_CLASSES.map((entry) => entry.id))
  const groupIds = new Set(PolicyCapabilities.CONTROL_GROUPS.map((entry) => entry.id))
  const paramIds = new Set(PolicyCapabilities.CONTROL_PARAMS.map((entry) => entry.id))

  it("offers the control dictionary in a stable order", () => {
    expect(PolicyCapabilities.CONTROLS.map((control) => control.id)).toEqual([
      "no_shell",
      "read_only",
      "no_delete",
      "block_destructive",
      "block_network",
      "no_package_install",
      "no_code_execution",
      "no_system_admin",
      "no_containers",
      "approve_edits",
      "protect_sensitive_files",
      "maximum_restriction",
    ])
    expect(PolicyCapabilities.controlOf("read_only")?.version).toBe(2)
  })

  it("keeps every control on capabilities, classes, groups and parameters the contract defines", () => {
    for (const control of PolicyCapabilities.CONTROLS) {
      expect(groupIds.has(control.group)).toBe(true)
      expect(control.capabilities.every(PolicyCapabilities.isCapability)).toBe(true)
      expect(control.classes.every((id) => classIds.has(id))).toBe(true)
      expect(control.params.every((id) => paramIds.has(id))).toBe(true)
      for (const included of control.includes) {
        expect(PolicyCapabilities.controlOf(included)?.kind).toBe("capability_deny")
      }
      expect(control.kind === "bundle").toBe(control.includes.length > 0)
    }
    const closure = [...PolicyCapabilities.CLOSURE.denied, ...PolicyCapabilities.CLOSURE.allowed]
    expect(closure.every((id) => classIds.has(id))).toBe(true)
  })

  it("groups the Add control menu into execution, files, network and system", () => {
    expect(PolicyCapabilities.CONTROL_GROUPS.map((group) => group.id)).toEqual(["execution", "files", "network", "system"])
    expect(PolicyCapabilities.controlsInGroup("network").map((control) => control.id)).toEqual(["block_network"])
    for (const group of PolicyCapabilities.CONTROL_GROUPS) {
      expect(PolicyCapabilities.controlsInGroup(group.id).length).toBeGreaterThan(0)
    }
  })

  it("expands maximum restriction into the deny controls and never the sandbox or the allow-list", () => {
    const expanded = PolicyCapabilities.expandControl("maximum_restriction").map((control) => control.id)
    expect(expanded).toContain("no_code_execution")
    expect(expanded).toContain("block_network")
    expect(expanded).not.toContain("read_only")
    expect(expanded).not.toContain("no_shell")
    expect(PolicyCapabilities.expandControl("no_delete").map((control) => control.id)).toEqual(["no_delete"])
    expect(() => PolicyCapabilities.expandControl("sandbox")).toThrow()
  })

  it("accepts a stored control only with known parameters at a version the contract offers", () => {
    expect(PolicyCapabilities.parseControl({ id: "no_delete", version: 1 })).toEqual({
      id: "no_delete",
      version: 1,
      params: {},
    })
    expect(
      PolicyCapabilities.parseControl({
        id: "no_delete",
        version: 1,
        params: { trustedPrograms: [{ name: "cargo", pathGlob: "/home/*/.cargo/bin/cargo" }] },
        onBlock: "continue",
      }).onBlock,
    ).toBe("continue")
    expect(() => PolicyCapabilities.parseControl({ id: "read_only", version: 3 })).toThrow()
    expect(() => PolicyCapabilities.parseControl({ id: "nope", version: 1 })).toThrow()
    expect(() => PolicyCapabilities.parseControl({ id: "no_delete", version: 1, params: { groups: ["env"] } })).toThrow()
    expect(() =>
      PolicyCapabilities.parseControl({ id: "protect_sensitive_files", version: 1, params: { groups: ["nope"] } }),
    ).toThrow()
    expect(() =>
      PolicyCapabilities.parseControl({
        id: "no_delete",
        version: 1,
        params: { trustedPrograms: [{ name: "../evil", pathGlob: "*" }] },
      }),
    ).toThrow()
    expect(() => PolicyCapabilities.parseControl({ id: "no_delete", version: 1, onBlock: "ask" })).toThrow()
  })

  it("starts a new control at the contract version with protective defaults", () => {
    expect(PolicyCapabilities.newControl("read_only")).toEqual({ id: "read_only", version: 2, params: {} })
    const sensitive = PolicyCapabilities.newControl("protect_sensitive_files")
    expect(sensitive.params.groups).toEqual(PolicyCapabilities.SENSITIVE_FILES.map((file) => file.id))
  })

  it("names the redundant controls in a combination and what covers them", () => {
    expect(PolicyCapabilities.redundancies(["no_delete", "block_destructive"])).toEqual([
      { id: "no_delete", coveredBy: "block_destructive" },
    ])
    expect(PolicyCapabilities.redundancies(["no_containers", "no_code_execution"])).toEqual([
      { id: "no_containers", coveredBy: "no_code_execution" },
    ])
    expect(PolicyCapabilities.redundancies(["read_only", "approve_edits", "no_shell"])).toEqual([
      { id: "approve_edits", coveredBy: "read_only" },
    ])
    expect(PolicyCapabilities.redundancies(["block_network", "no_delete"])).toEqual([])
  })

  it("carries the on-block defaults and the background process cap", () => {
    expect(PolicyCapabilities.POLICY_BLOCK.default).toBe("end_turn")
    expect(PolicyCapabilities.POLICY_BLOCK.perTurnLimit).toEqual({ default: 2, min: 1, max: 10 })
    expect(PolicyCapabilities.POLICY_BLOCK.perSessionLimit).toEqual({ default: 5, min: 1, max: 10 })
    expect(PolicyCapabilities.BACKGROUND_PROCESS_CAP).toBe(8)
  })
})

describe("PolicyCapabilities read-only allow-list", () => {
  const list = PolicyCapabilities.READ_ONLY_ALLOWLIST
  const programs = [
    ...list.shell.posix,
    ...list.shell.git.subcommands,
    ...list.shell.powershell.cmdlets,
    ...list.shell.cmd,
  ]

  it("is version 2 of the read-only control", () => {
    expect(list.version).toBe(PolicyCapabilities.controlOf("read_only")?.version ?? 0)
  })

  it("gives every entry at least one allowed and one refused example", () => {
    for (const program of programs) {
      expect(program.examples.allowed.length).toBeGreaterThan(0)
      expect(program.examples.denied.length).toBeGreaterThan(0)
    }
  })

  it("lists each program once per shell", () => {
    for (const entries of [list.shell.posix, list.shell.git.subcommands, list.shell.powershell.cmdlets, list.shell.cmd]) {
      const names = entries.map((entry) => entry.name.toLowerCase())
      expect(new Set(names).size).toBe(names.length)
    }
  })

  it("names exactly the POSIX programs the design admits and none it refuses", () => {
    const names = list.shell.posix.map((entry) => entry.name)
    for (const refused of ["vi", "vim", "nano", "bash", "sh", "curl", "wget", "perl", "ruby"]) {
      expect(names).not.toContain(refused)
    }
    for (const admitted of ["ls", "cat", "find", "sed", "sort", "uniq", "rg", "jq", "env", "command", "awk", "less", "xargs"]) {
      expect(names).toContain(admitted)
    }
  })

  it("keeps the refused tools off the allowed tool list and the network tools separate", () => {
    for (const denied of list.tools.denied) expect(list.tools.allowed).not.toContain(denied)
    for (const network of list.tools.allowedUnlessNoNetwork) expect(list.tools.allowed).not.toContain(network)
    const blockNetwork = PolicyCapabilities.controlOf("block_network")
    expect([...(blockNetwork?.tools ?? [])].sort()).toEqual([...list.tools.allowedUnlessNoNetwork].sort())
    expect(PolicyCapabilities.controlOf("read_only")?.tools).toEqual(list.tools.denied)
  })

  it("lists the allowed options of every POSIX program and git subcommand, never a denied one", () => {
    for (const program of [...list.shell.posix, ...list.shell.git.subcommands]) {
      const options = program.options
      expect(options).toBeDefined()
      const listed = [
        ...(options?.long ?? []),
        ...(options?.longValue ?? []),
        ...(options?.longOptional ?? []),
        ...(options?.longTwoValues ?? []),
        ...[...(options?.short ?? ""), ...(options?.shortValue ?? ""), ...(options?.shortOptional ?? "")].map(
          (letter) => `-${letter}`,
        ),
      ]
      for (const denied of program.deniedFlags ?? []) expect(listed).not.toContain(denied)
    }
  })

  it("admits language runtimes only for their version query", () => {
    for (const name of ["node", "python", "rustc", "java", "dotnet"]) {
      const program = list.shell.posix.find((entry) => entry.name === name)
      expect(program?.maxOperands).toBe(0)
      expect(program?.requiredAnyFlag?.length ?? 0).toBeGreaterThan(0)
    }
  })

  it("admits remote tools only through read subcommands", () => {
    const names = (programs: readonly PolicyCapabilities.ReadOnlyProgram[] | undefined): string[] =>
      (programs ?? []).map((entry) => entry.name)
    const tool = (name: string) => list.shell.posix.find((entry) => entry.name === name)
    expect(names(tool("docker")?.subcommands)).not.toContain("run")
    expect(names(tool("kubectl")?.subcommands)).not.toContain("apply")
    expect(names(tool("helm")?.subcommands)).not.toContain("install")
    expect(names(tool("gh")?.subcommands?.find((entry) => entry.name === "pr")?.subcommands)).not.toContain("merge")
    expect(names(tool("aws")?.subcommands?.find((entry) => entry.name === "s3")?.subcommands)).toEqual(["ls"])
  })

  it("gives every nested subcommand its own allowed and refused example", () => {
    const nested = (programs: readonly PolicyCapabilities.ReadOnlyProgram[]): PolicyCapabilities.ReadOnlyProgram[] =>
      programs.flatMap((entry) => [entry, ...nested(entry.subcommands ?? [])])
    for (const program of nested(list.shell.posix)) {
      expect(program.examples.allowed.length).toBeGreaterThan(0)
      expect(program.examples.denied.length).toBeGreaterThan(0)
    }
  })

  it("refuses the git flags that load configuration or run code", () => {
    expect(list.shell.git.refusedGlobalFlags).toEqual(
      expect.arrayContaining(["-c", "--config-env", "--exec-path"]),
    )
  })
})
