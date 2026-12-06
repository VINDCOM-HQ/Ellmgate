import { describe, expect, it } from "bun:test"
import { existsSync } from "node:fs"
import path from "node:path"
import { ENGINE_CLI, loadContract, readText, REPO_ROOT } from "./contract"
import { ancestry, descendants, elements, only, parseXml, type XmlElement } from "./xml"

const GROUP_POLICY_NAMESPACE = "http://schemas.microsoft.com/GroupPolicy/2006/07/PolicyDefinitions"
const ADMX_SECTION_ORDER = ["policyNamespaces", "supersededAdm", "resources", "supportedOn", "categories", "policies"]
const POLICY_CHILD_ORDER = [
  "parentCategory",
  "seeAlso",
  "keywords",
  "supportedOn",
  "enabledValue",
  "disabledValue",
  "enabledList",
  "disabledList",
  "elements",
]
const WIX_NAMESPACE = "http://wixtoolset.org/schemas/v4/wxs"
const ALLOWED_DIRECTORY_SIDS = new Set(["SY", "BA", "BU"])
const READ_ONLY_FILE_RIGHTS = new Set(["0x1200a9", "FR", "FRFX", "GR", "GRGX"])

const admx = async () => parseXml(await readText("packaging/mdm/windows/admx/Ellmgate.admx"))
const adml = async () => parseXml(await readText("packaging/mdm/windows/admx/en-US/Ellmgate.adml"))
const wix = async () => parseXml(await readText("packaging/mdm/windows/wix/EllmgateEnrollmentPolicy.wxs"))

function references(root: XmlElement, kind: "string" | "presentation"): readonly string[] {
  const pattern = new RegExp(`^\\$\\(${kind}\\.([A-Za-z0-9_]+)\\)$`)
  return descendants(root, "policy")
    .concat(descendants(root, "category"), descendants(root, "definition"))
    .flatMap((element) => Object.values(element.attributes))
    .flatMap((value) => {
      const match = pattern.exec(value)
      return match?.[1] ? [match[1]] : []
    })
}

function inOrder(names: readonly string[], order: readonly string[]): boolean {
  const positions = names.map((name) => order.indexOf(name))
  return positions.every((position, index) => position >= 0 && (index === 0 || position >= (positions[index - 1] ?? 0)))
}

function policyValueName(policy: XmlElement): { readonly name: string; readonly type: "REG_SZ" | "REG_DWORD" } {
  const valueName = policy.attributes.valueName
  if (valueName !== undefined) {
    const decimals = ["enabledValue", "disabledValue"].map((name) => only(only(policy, name), "decimal"))
    expect(decimals.map((decimal) => decimal.attributes.value)).toEqual(["1", "0"])
    return { name: valueName, type: "REG_DWORD" }
  }
  const [text, ...rest] = elements(only(policy, "elements"))
  expect(rest).toHaveLength(0)
  expect(text?.name).toBe("text")
  expect(text?.attributes.expandable ?? "false").toBe("false")
  expect(text?.attributes.required).toBe("true")
  return { name: text?.attributes.valueName ?? "", type: "REG_SZ" }
}

describe("ADMX and ADML templates", () => {
  it("are Group Policy definition files with matching revisions and sections in schema order", async () => {
    const definitions = await admx()
    const resources = await adml()
    expect(definitions.name).toBe("policyDefinitions")
    expect(resources.name).toBe("policyDefinitionResources")
    for (const root of [definitions, resources]) {
      expect(root.attributes.xmlns).toBe(GROUP_POLICY_NAMESPACE)
      expect(root.attributes.schemaVersion).toBe("1.0")
    }
    expect(resources.attributes.revision).toBe(definitions.attributes.revision)
    expect(only(definitions, "resources").attributes.minRequiredRevision).toBe(resources.attributes.revision)
    expect(
      inOrder(
        elements(definitions).map((element) => element.name),
        ADMX_SECTION_ORDER,
      ),
    ).toBe(true)
    expect(only(definitions, "policyNamespaces").children.length).toBeGreaterThan(0)
    expect(elements(resources).map((element) => element.name)).toEqual(["displayName", "description", "resources"])
  })

  it("define exactly the engine's machine policy values with the engine's registry types", async () => {
    const contract = await loadContract()
    const policies = descendants(await admx(), "policy")
    for (const policy of policies) {
      expect(policy.attributes.class).toBe("Machine")
      expect(policy.attributes.key).toBe(contract.registry.key)
      expect(
        inOrder(
          elements(policy).map((element) => element.name),
          POLICY_CHILD_ORDER,
        ),
      ).toBe(true)
    }
    const defined = policies.map(policyValueName).sort((left, right) => left.name.localeCompare(right.name))
    const expected = contract.values
      .map((entry) => ({ name: entry.name, type: entry.registryType }))
      .sort((left, right) => left.name.localeCompare(right.name))
    expect(defined).toEqual(expected)
  })

  it("resolve every category, support, string and presentation reference with nothing unused", async () => {
    const definitions = await admx()
    const resources = only(await adml(), "resources")
    const strings = elements(only(resources, "stringTable"), "string").map((element) => element.attributes.id)
    const presentations = elements(only(resources, "presentationTable"), "presentation")
    expect(new Set(strings).size).toBe(strings.length)
    expect([...new Set(references(definitions, "string"))].sort()).toEqual([...strings].sort() as string[])
    expect([...new Set(references(definitions, "presentation"))].sort()).toEqual(
      presentations.map((element) => element.attributes.id).sort() as string[],
    )
    const categories = new Set(descendants(definitions, "category").map((element) => element.attributes.name))
    const support = new Set(descendants(definitions, "definition").map((element) => element.attributes.name))
    for (const ref of descendants(definitions, "parentCategory")) expect(categories.has(ref.attributes.ref)).toBe(true)
    for (const policy of descendants(definitions, "policy")) {
      expect(support.has(only(policy, "supportedOn").attributes.ref)).toBe(true)
    }
    const textIds = descendants(definitions, "text").map((element) => element.attributes.id)
    const textBoxRefs = presentations.flatMap((presentation) =>
      elements(presentation, "textBox").map((box) => box.attributes.refId),
    )
    expect([...textBoxRefs].sort()).toEqual([...textIds].sort())
  })
})

function registryLocation(root: XmlElement, value: XmlElement): { readonly hive?: string; readonly key?: string } {
  const key = ancestry(root, value)
    .toReversed()
    .find((element) => element.name === "RegistryKey")
  return { hive: value.attributes.Root ?? key?.attributes.Root, key: value.attributes.Key ?? key?.attributes.Key }
}

function owningComponent(root: XmlElement, element: XmlElement): XmlElement | undefined {
  return ancestry(root, element)
    .toReversed()
    .find((candidate) => candidate.name === "Component")
}

function parseSddl(sddl: string) {
  const match = /^O:(\w+)G:(\w+)D:([A-Z]*)((?:\([^)]*\))+)$/.exec(sddl)
  if (!match) throw new Error(`Unexpected SDDL ${sddl}`)
  const aces = [...(match[4] ?? "").matchAll(/\(([^)]*)\)/g)].map((ace) => {
    const [type, flags, rights, , , sid] = (ace[1] ?? "").split(";")
    return { type, flags, rights, sid }
  })
  return { owner: match[1], flags: match[3] ?? "", aces }
}

describe("WiX enrolment policy package", () => {
  it("writes only the engine's policy values under HKLM in the 64-bit view with the engine's types", async () => {
    const contract = await loadContract()
    const root = await wix()
    expect(root.attributes.xmlns).toBe(WIX_NAMESPACE)
    const allValues = descendants(root, "RegistryValue")
    for (const value of allValues) expect(owningComponent(root, value)?.attributes.Bitness).toBe("always64")
    const values = allValues.filter((value) => registryLocation(root, value).key === contract.registry.key)
    const others = allValues.filter((value) => !values.includes(value))
    expect(others.map((value) => [registryLocation(root, value), value.attributes.Name])).toEqual([
      [{ hive: "HKLM", key: String.raw`SOFTWARE\Ellmgate\EnrollmentPolicy` }, "CliPath"],
    ])
    const written = values.map((value) => {
      const location = registryLocation(root, value)
      expect(location).toEqual({ hive: contract.registry.hive, key: contract.registry.key })
      expect(value.attributes.Value).toMatch(/^\[ELLMGATE_[A-Z_]+\]$/)
      expect(value.attributes.Value).not.toContain("TOKEN")
      return { name: value.attributes.Name, type: value.attributes.Type === "integer" ? "REG_DWORD" : "REG_SZ" }
    })
    for (const value of values) expect(["string", "integer"]).toContain(value.attributes.Type)
    expect(written.sort((left, right) => (left.name ?? "").localeCompare(right.name ?? ""))).toEqual(
      contract.values
        .map((entry) => ({ name: entry.name, type: entry.registryType }))
        .sort((left, right) => left.name.localeCompare(right.name)),
    )
    const searches = descendants(root, "RegistrySearch")
    for (const search of searches) expect(search.attributes.Bitness).toBe("always64")
    expect(
      searches
        .filter((search) => search.attributes.Key === contract.registry.key)
        .map((s) => s.attributes.Name)
        .sort(),
    ).toEqual(contract.values.map((entry) => entry.name).sort())
  })

  it("creates the machine directory under ProgramData with a protected administrator-only DACL", async () => {
    const root = await wix()
    const programData = descendants(root, "StandardDirectory").find(
      (element) => element.attributes.Id === "CommonAppDataFolder",
    )
    const ellmgate = programData ? only(programData, "Directory") : undefined
    expect(ellmgate?.attributes.Name).toBe("Ellmgate")
    expect(ellmgate ? only(ellmgate, "Directory").attributes.Name : undefined).toBe("Machine")
    const folders = descendants(root, "CreateFolder")
    expect(folders).toHaveLength(2)
    for (const folder of folders) {
      const sddl = parseSddl(only(folder, "PermissionEx").attributes.Sddl ?? "")
      expect(["BA", "SY"]).toContain(sddl.owner)
      expect(sddl.flags).toContain("P")
      for (const ace of sddl.aces) {
        expect(ace.type).toBe("A")
        expect(ALLOWED_DIRECTORY_SIDS.has(ace.sid ?? "")).toBe(true)
        if (ace.sid === "BU") expect(READ_ONLY_FILE_RIGHTS.has(ace.rights ?? "")).toBe(true)
        else expect(ace.rights).toBe("FA")
      }
      expect(sddl.aces.map((ace) => ace.sid).sort()).toEqual(["BA", "BU", "SY"])
    }
    const keyPermission = only(
      only(descendants(root, "Component").find((c) => c.attributes.Id === "PolicyKey") as XmlElement, "RegistryKey"),
      "PermissionEx",
    )
    const keySddl = parseSddl(keyPermission.attributes.Sddl ?? "")
    expect(keySddl.flags).toContain("P")
    expect(keySddl.aces.filter((ace) => ace.sid === "BU").map((ace) => ace.rights)).toEqual(["KR"])
  })

  it("refuses to install over a ProgramData folder that anyone but an administrator owns", async () => {
    const root = await wix()
    const action = descendants(root, "CustomAction").find(
      (element) => element.attributes.Id === "CheckEllmgateDataDirOwners",
    )
    const command = descendants(root, "SetProperty").find(
      (element) => element.attributes.Id === "CheckEllmgateDataDirOwners",
    )?.attributes.Value
    const scheduled = descendants(root, "Custom").find(
      (element) => element.attributes.Action === "CheckEllmgateDataDirOwners",
    )
    expect(action?.attributes.Impersonate).toBe("no")
    expect(action?.attributes.Execute).toBe("deferred")
    expect(action?.attributes.Return).toBe("check")
    expect(scheduled?.attributes.Before).toBe("CreateFolders")
    expect(scheduled?.attributes.Condition).toContain('NOT (REMOVE ~= "ALL")')
    for (const fragment of [
      "[EllmgateDataDir]",
      "S-1-5-32-544",
      "S-1-5-18",
      "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464",
      "-Recurse",
      "ReparsePoint",
      "exit 1",
    ]) {
      expect(command).toContain(fragment)
    }
    expect(command).not.toContain("takeown")
    expect(command).not.toContain("/setowner")
  })

  it("checks the machine log folder itself but not the per-user log folders users own inside it", async () => {
    const root = await wix()
    const sets = descendants(root, "SetProperty")
    for (const id of ["CheckEllmgateDataDirOwners", "RecheckEllmgateDataDirOwners"]) {
      const command = sets.find((element) => element.attributes.Id === id)?.attributes.Value ?? ""
      expect(command).not.toContain("Get-ChildItem -LiteralPath $d -Recurse")
      expect(command).toContain("foreach ($c in @(Get-ChildItem -LiteralPath $d -Force)) { $items += $c;")
      expect(command).toContain(
        "if ($c.PSIsContainer -and $c.Name -ne 'logs') { $items += @(Get-ChildItem -LiteralPath $c.FullName -Recurse -Force) }",
      )
      expect(command.indexOf("$items += $c")).toBeLessThan(command.indexOf("foreach ($i in $items)"))
      expect(command.indexOf("foreach ($i in $items)")).toBeLessThan(command.indexOf("ReparsePoint"))
      expect(command.indexOf("foreach ($i in $items)")).toBeLessThan(command.indexOf("GetOwner"))
    }
  })

  it("deletes the plaintext token files earlier terminal clients left in ProgramData only after the owner check passes", async () => {
    const root = await wix()
    const command =
      descendants(root, "SetProperty").find((element) => element.attributes.Id === "CheckEllmgateDataDirOwners")
        ?.attributes.Value ?? ""
    for (const name of ["tokens.json", "community-tokens.json"]) {
      expect(command).toContain(`'${name}'`)
    }
    expect(command).toContain("Remove-Item -LiteralPath")
    expect(command.indexOf("GetOwner")).toBeLessThan(command.indexOf("Remove-Item"))
    expect(command.lastIndexOf("ReparsePoint")).toBeLessThan(command.indexOf("Remove-Item"))
  })

  it("scans the folder owners again after the directory ACLs are applied", async () => {
    const root = await wix()
    const action = descendants(root, "CustomAction").find(
      (element) => element.attributes.Id === "RecheckEllmgateDataDirOwners",
    )
    const command =
      descendants(root, "SetProperty").find((element) => element.attributes.Id === "RecheckEllmgateDataDirOwners")
        ?.attributes.Value ?? ""
    const scheduled = descendants(root, "Custom").find(
      (element) => element.attributes.Action === "RecheckEllmgateDataDirOwners",
    )
    expect(action?.attributes.Impersonate).toBe("no")
    expect(action?.attributes.Execute).toBe("deferred")
    expect(action?.attributes.Return).toBe("check")
    expect(scheduled?.attributes.After).toBe("ProtectEllmgateMachineDir")
    expect(command).toContain("GetOwner")
    expect(command).toContain("S-1-5-32-544")
    expect(command).not.toContain("Remove-Item")
  })

  it("redeems an activation token once as SYSTEM through the CLI contract and always deletes the file", async () => {
    const root = await wix()
    const actions = new Map(descendants(root, "CustomAction").map((action) => [action.attributes.Id, action]))
    const commands = new Map(descendants(root, "SetProperty").map((set) => [set.attributes.Id, set.attributes.Value]))
    const scheduled = new Map(descendants(root, "Custom").map((custom) => [custom.attributes.Action, custom]))
    for (const id of [
      "RedeemEnrollmentToken",
      "DeleteEnrollmentTokenFile",
      "DeleteEnrollmentTokenFileOnRollback",
      "UnenrollMachine",
    ]) {
      expect(actions.get(id)?.attributes.Impersonate).toBe("no")
      expect(scheduled.has(id)).toBe(true)
    }
    expect(actions.get("RedeemEnrollmentToken")?.attributes.Execute).toBe("deferred")
    expect(actions.get("DeleteEnrollmentTokenFileOnRollback")?.attributes.Execute).toBe("rollback")
    expect(commands.get("RedeemEnrollmentToken")).toBe(
      '"[ELLMGATE_CLI]" enroll --machine --token-file "[ELLMGATE_TOKEN_FILE]" [RequireTpmArgument] [RequireMakArgument]',
    )
    expect(commands.get("UnenrollMachine")).toBe('"[ELLMGATE_CLI]" unenroll --machine --yes')
    expect(commands.get("DeleteEnrollmentTokenFile")).toContain('del /f /q /a "[ELLMGATE_TOKEN_FILE]"')
    expect(scheduled.get("RedeemEnrollmentToken")?.attributes.After).toBe("DeleteEnrollmentTokenFileOnRollback")
    expect(scheduled.get("DeleteEnrollmentTokenFileOnRollback")?.attributes.After).toBe("WriteRegistryValues")
    expect(scheduled.get("DeleteEnrollmentTokenFile")?.attributes.After).toBe("RedeemEnrollmentToken")
    expect(scheduled.get("UnenrollMachine")?.attributes.Condition).toContain("NOT UPGRADINGPRODUCTCODE")
    expect(actions.get("UnenrollMachine")?.attributes.Return).toBe("ignore")
  })

  it("attests the machine as SYSTEM only when ELLMGATE_ATTEST=1 and never blocks the install", async () => {
    const root = await wix()
    const actions = new Map(descendants(root, "CustomAction").map((action) => [action.attributes.Id, action]))
    const commands = new Map(descendants(root, "SetProperty").map((set) => [set.attributes.Id, set.attributes.Value]))
    const scheduled = new Map(descendants(root, "Custom").map((custom) => [custom.attributes.Action, custom]))
    expect(actions.get("AttestMachine")?.attributes).toMatchObject({
      Impersonate: "no",
      Execute: "deferred",
      Return: "ignore",
    })
    expect(commands.get("AttestMachine")).toBe('"[ELLMGATE_CLI]" enrollment attest --machine [RequireTpmArgument]')
    expect(scheduled.get("AttestMachine")?.attributes.After).toBe("DeleteEnrollmentTokenFile")
    expect(scheduled.get("AttestMachine")?.attributes.Condition).toBe(
      'ELLMGATE_ATTEST = "1" AND ELLMGATE_CLI AND NOT (REMOVE ~= "ALL")',
    )
    const conditions = descendants(root, "Launch").map((launch) => launch.attributes.Condition ?? "")
    expect(conditions).toContain('NOT ELLMGATE_ATTEST OR ELLMGATE_ATTEST = "0" OR ELLMGATE_ATTEST = "1"')
    expect(conditions).toContain('NOT ELLMGATE_ATTEST = "1" OR ELLMGATE_CLI')
    const removed = descendants(root, "RemoveFile").map((file) => file.attributes.Name)
    expect(removed).toEqual(
      expect.arrayContaining(["enrollment-record.json", "machine-attestation.json", "machine-user-keys.json"]),
    )
  })

  it("passes --require-tpm and --require-mak only for ELLMGATE_REQUIRE_TPM=1 and ELLMGATE_REQUIRE_MAK=1", async () => {
    const root = await wix()
    const secure = new Map(
      descendants(root, "Property").map((property) => [property.attributes.Id, property.attributes.Secure]),
    )
    expect(secure.get("ELLMGATE_REQUIRE_TPM")).toBe("yes")
    expect(secure.get("ELLMGATE_REQUIRE_MAK")).toBe("yes")
    const setters = descendants(root, "SetProperty").filter((set) =>
      ["RequireTpmArgument", "RequireMakArgument"].includes(set.attributes.Id ?? ""),
    )
    expect(
      setters.map((set) => [
        set.attributes.Id,
        set.attributes.Value,
        set.attributes.Condition,
        set.attributes.After,
        set.attributes.Sequence,
      ]),
    ).toEqual([
      ["RequireTpmArgument", "--require-tpm", 'ELLMGATE_REQUIRE_TPM = "1"', "CostFinalize", "execute"],
      ["RequireMakArgument", "--require-mak", 'ELLMGATE_REQUIRE_MAK = "1"', "CostFinalize", "execute"],
    ])
    const commands = new Map(descendants(root, "SetProperty").map((set) => [set.attributes.Id, set.attributes.Value]))
    expect(commands.get("RedeemEnrollmentToken")).toContain("[RequireTpmArgument] [RequireMakArgument]")
    expect(commands.get("AttestMachine")).toContain("[RequireTpmArgument]")
    expect(commands.get("AttestMachine")).not.toContain("RequireMak")
    expect(commands.get("UnenrollMachine")).not.toContain("Require")
    const conditions = descendants(root, "Launch").map((launch) => launch.attributes.Condition ?? "")
    for (const name of ["ELLMGATE_REQUIRE_TPM", "ELLMGATE_REQUIRE_MAK"]) {
      expect(conditions).toContain(`NOT ${name} OR ${name} = "0" OR ${name} = "1"`)
    }
    expect(conditions).toContain('NOT ELLMGATE_REQUIRE_TPM = "1" OR ELLMGATE_TOKEN_FILE OR ELLMGATE_ATTEST = "1"')
    expect(conditions).toContain('NOT ELLMGATE_REQUIRE_MAK = "1" OR ELLMGATE_TOKEN_FILE')
  })

  it("refuses token file paths that could break out of the quoted command line", async () => {
    const root = await wix()
    const properties = new Map(
      descendants(root, "Property").map((property) => [property.attributes.Id, property.attributes.Value]),
    )
    const conditions = descendants(root, "Launch").map((launch) => launch.attributes.Condition ?? "")
    const guard = conditions.find((condition) => condition.startsWith("NOT ELLMGATE_TOKEN_FILE OR NOT ("))
    expect(guard).toBeDefined()
    for (const [id, character] of [
      ["QUOTE_CHARACTER", '"'],
      ["AMPERSAND_CHARACTER", "&"],
      ["PIPE_CHARACTER", "|"],
      ["PERCENT_CHARACTER", "%"],
    ] as const) {
      expect(properties.get(id)).toBe(character)
      expect(guard).toContain(`ELLMGATE_TOKEN_FILE >< ${id}`)
    }
  })

  it("redeems a machine token only with an expected deployment and pinned keys", async () => {
    const root = await wix()
    const conditions = descendants(root, "Launch").map((launch) => launch.attributes.Condition ?? "")
    expect(conditions).toContain("NOT ELLMGATE_TOKEN_FILE OR (ELLMGATE_DEPLOYMENT_ID AND ELLMGATE_PINNED_KEYS)")
  })

  it("finds the installed engine binary by default and accepts only ellmgate-engine.exe", async () => {
    const root = await wix()
    const conditions = descendants(root, "Launch").map((launch) => launch.attributes.Condition ?? "")
    expect(conditions).toContain(`NOT ELLMGATE_CLI OR ELLMGATE_CLI ~>> "\\${ENGINE_CLI.windowsFile}"`)
    const detected = descendants(root, "Property").find(
      (property) => property.attributes.Id === "DETECTED_ELLMGATE_CLI",
    )
    const directory = detected ? only(detected, "DirectorySearch") : undefined
    expect(directory?.attributes.Path).toBe(`[ProgramFiles64Folder]${ENGINE_CLI.windowsDirectory}`)
    expect(directory?.attributes.Depth).toBe("0")
    expect(directory ? only(directory, "FileSearch").attributes.Name : undefined).toBe(ENGINE_CLI.windowsFile)
    const detect = descendants(root, "SetProperty").find((set) => set.attributes.Action === "DetectCli")
    expect(detect?.attributes.Id).toBe("ELLMGATE_CLI")
    expect(detect?.attributes.Value).toBe("[DETECTED_ELLMGATE_CLI]")
    expect(detect?.attributes.After).toBe("RecallCli")
    expect(detect?.attributes.Condition).toBe("NOT ELLMGATE_CLI AND DETECTED_ELLMGATE_CLI")
  })

  it("refuses token-looking policy values and removes the policy key on uninstall", async () => {
    const root = await wix()
    const conditions = descendants(root, "Launch").map((launch) => launch.attributes.Condition ?? "")
    expect(conditions.some((condition) => condition.includes('~>< "egt_"'))).toBe(true)
    expect(conditions.some((condition) => condition.includes('~<< "https://"'))).toBe(true)
    expect(conditions.some((condition) => condition.includes("ELLMGATE_CLI ~<< ProgramFiles64Folder"))).toBe(true)
    const policyKey = descendants(root, "RegistryKey")
    expect(policyKey.map((key) => [key.attributes.Key, key.attributes.ForceDeleteOnUninstall])).toEqual([
      [String.raw`SOFTWARE\Policies\Ellmgate`, "yes"],
    ])
    expect(descendants(root, "MajorUpgrade").map((upgrade) => upgrade.attributes.Schedule)).toEqual([
      "afterInstallExecute",
    ])
  })

  it("names VINDCOM as the manufacturer and shows the Ellmgate app icon in Installed apps", async () => {
    const root = await wix()
    const pkg = only(root, "Package")
    expect(pkg.attributes.Manufacturer).toBe("VINDCOM")
    expect(only(pkg, "SummaryInformation").attributes.Manufacturer).toBe("VINDCOM")
    const icon = only(pkg, "Icon")
    const arpIcon = descendants(root, "Property").find((property) => property.attributes.Id === "ARPPRODUCTICON")
    expect(arpIcon?.attributes.Value).toBe(icon.attributes.Id)
    expect(icon.attributes.Id).toEndWith(".ico")
    const source = icon.attributes.SourceFile ?? ""
    expect(source.startsWith("$(sys.SOURCEFILEDIR)")).toBe(true)
    const relative = source.slice("$(sys.SOURCEFILEDIR)".length).replaceAll("\\", "/")
    const resolved = path.resolve(REPO_ROOT, "packaging/mdm/windows/wix", relative)
    expect(path.relative(REPO_ROOT, resolved).replaceAll("\\", "/")).toBe(
      "packages/desktop/src-tauri/icons/prod/icon.ico",
    )
    expect(existsSync(resolved)).toBe(true)
  })
})
