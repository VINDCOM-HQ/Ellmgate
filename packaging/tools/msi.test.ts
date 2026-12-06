import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { REPO_ROOT } from "@ellmgate-ai/script"
import { bmpPixel, readBmpHeader } from "../../packages/desktop/scripts/installer/bmp"
import { msiBundleDir, pickBuiltMsi, sidecarPath, tauriBuildArgs, windowsTarget } from "./build-msi"
import {
  COMMUNITY_COMPONENT_GROUP,
  COMMUNITY_FRAGMENT,
  ENTERPRISE_COMPONENT_GROUP,
  msiEdition,
  wixFragments,
} from "./msi-edition"
import { attributeOf, elementAt, endTag, startTag, tagOpening, tagStartingWith } from "./markup"
import { tauriOverlay } from "./tauri-overlay"
import { MACHINE_DATA_SDDL, ORDERED_INSTALL, ORDERED_UNINSTALL } from "./validate-msi"

const TAURI = path.join(REPO_ROOT, "packages/desktop/src-tauri")
const json = (name: string) => JSON.parse(readFileSync(path.join(TAURI, name), "utf8"))
const FRAGMENT = readFileSync(path.join(TAURI, "windows/ellmgate-installer.wxs"), "utf8")

function sequenced(action: string): string {
  return elementAt(FRAGMENT, tagOpening("Custom", { Action: action }), "Custom")
}

function quietExecAction(id: string): string {
  return startTag(
    "CustomAction",
    {
      Id: id,
      BinaryKey: "WixCA",
      DllEntry: "WixQuietExec64",
      Execute: "deferred",
      Impersonate: "no",
      Return: "check",
    },
    " />",
  )
}

function machineDataPermission(): string {
  return startTag("PermissionEx", { Sddl: MACHINE_DATA_SDDL }, " />")
}

function componentBlock(id: string): string {
  const start = FRAGMENT.indexOf(tagOpening("Component", { Id: id }))
  return start < 0 ? "" : FRAGMENT.slice(start, FRAGMENT.indexOf("</Component>", start))
}

function groupBlock(): string {
  const start = FRAGMENT.indexOf('<ComponentGroup Id="EllmgateInstallerActions"')
  return start < 0 ? "" : FRAGMENT.slice(start, FRAGMENT.indexOf("</ComponentGroup>", start))
}

function commandOf(id: string): string {
  const tag = tagStartingWith(FRAGMENT, tagOpening("SetProperty", { Id: id }))
  return (attributeOf(tag, "Value") ?? "").replaceAll("&quot;", '"').replaceAll("&amp;", "&")
}

describe("Tauri overlay", () => {
  it("stamps the product version and the numeric MSI and bundle versions", () => {
    expect(tauriOverlay("0.1.0-dev.202611170130")).toEqual({
      version: "0.1.0-dev.202611170130",
      bundle: { windows: { wix: { version: "0.1.0" } }, macOS: { bundleVersion: "0.1.0" } },
    })
  })

  it("links only the Community installer fragment into a Community MSI", () => {
    expect(tauriOverlay("0.1.0", wixFragments("community")).bundle.windows.wix).toEqual({
      version: "0.1.0",
      fragmentPaths: [COMMUNITY_FRAGMENT],
      componentGroupRefs: [COMMUNITY_COMPONENT_GROUP],
    })
  })

  it("adds the Enterprise installer fragment and its component group to an Enterprise MSI", () => {
    const wix = tauriOverlay("0.1.0", wixFragments("enterprise", "/enterprise/fragment.wxs")).bundle.windows.wix
    expect(wix.fragmentPaths).toEqual([COMMUNITY_FRAGMENT, "/enterprise/fragment.wxs"])
    expect(wix.componentGroupRefs).toEqual([COMMUNITY_COMPONENT_GROUP, ENTERPRISE_COMPONENT_GROUP])
  })
})

describe("MSI edition", () => {
  it("follows the checked-out tree when the release does not name an edition", () => {
    expect(msiEdition(undefined, false)).toBe("community")
    expect(msiEdition("", true)).toBe("enterprise")
  })

  it("builds a Community MSI from a tree that also holds the Enterprise fragment when asked", () => {
    expect(msiEdition("community", true)).toBe("community")
  })

  it("refuses an Enterprise MSI without the Enterprise fragment and an unknown edition", () => {
    expect(() => msiEdition("enterprise", false)).toThrow("not in this tree")
    expect(() => msiEdition("premium", true)).toThrow("must be community or enterprise")
  })
})

describe("MSI build helpers", () => {
  it("builds only the MSI from the release configuration", () => {
    expect(tauriBuildArgs("o.json", "x86_64-pc-windows-msvc")).toEqual([
      "run",
      "tauri",
      "build",
      "--ci",
      "--config",
      "src-tauri/tauri.prod.conf.json",
      "--config",
      "o.json",
      "--bundles",
      "msi",
      "--target",
      "x86_64-pc-windows-msvc",
    ])
  })

  it("finds the staged sidecars and the bundle folder per target", () => {
    expect(windowsTarget("x64")).toBe("x86_64-pc-windows-msvc")
    expect(windowsTarget("arm64")).toBe("aarch64-pc-windows-msvc")
    expect(sidecarPath("ellmgate-engine", "x86_64-pc-windows-msvc")).toEndWith(
      path.join("src-tauri", "sidecars", "ellmgate-engine-x86_64-pc-windows-msvc.exe"),
    )
    expect(msiBundleDir("T", "x86_64-pc-windows-msvc")).toBe(
      path.join("T", "x86_64-pc-windows-msvc", "release", "bundle", "msi"),
    )
  })

  it("picks the one MSI Tauri wrote for this version", () => {
    expect(pickBuiltMsi(["Ellmgate_0.1.0+local_x64_en-US.msi", "Ellmgate_0.0.9_x64_en-US.msi"], "0.1.0+local")).toBe(
      "Ellmgate_0.1.0+local_x64_en-US.msi",
    )
    expect(() => pickBuiltMsi(["Ellmgate_0.0.9_x64_en-US.msi"], "0.1.0")).toThrow("found 0")
  })
})

describe("Tauri bundle configuration", () => {
  it("builds the MSI on Windows and the app bundle on macOS, and nothing on Linux", () => {
    expect(json("tauri.conf.json").bundle.targets).toEqual(["msi", "app"])
    expect(json("tauri.windows.conf.json").bundle.targets).toEqual(["msi"])
    expect(json("tauri.macos.conf.json").bundle.targets).toEqual(["app"])
    expect(json("tauri.conf.json").bundle.linux).toBeUndefined()
    expect(json("tauri.prod.conf.json").bundle.linux).toBeUndefined()
  })

  it("keeps fixed, distinct upgrade codes for the release and development MSIs", () => {
    const dev = json("tauri.conf.json").bundle.windows.wix
    const release = json("tauri.prod.conf.json").bundle.windows.wix
    expect(dev.upgradeCode).toMatch(/^[0-9A-F-]{36}$/)
    expect(release.upgradeCode).toMatch(/^[0-9A-F-]{36}$/)
    expect(dev.upgradeCode).not.toBe(release.upgradeCode)
    expect(dev.version).toBeUndefined()
  })

  it("links the installer fragment through its component group", () => {
    const wix = json("tauri.conf.json").bundle.windows.wix
    expect(wix.fragmentPaths).toEqual(["windows/ellmgate-installer.wxs"])
    expect(wix.componentGroupRefs).toEqual(["EllmgateInstallerActions"])
    expect(FRAGMENT).toContain('<ComponentGroup Id="EllmgateInstallerActions"')
    expect(json("tauri.conf.json").bundle.publisher).toBe("VINDCOM")
  })

  it("links the Visual C++ runtime statically into the Windows app from the base configuration only", () => {
    expect(json("tauri.conf.json").build.windows).toEqual({ staticVCRuntime: true })
    for (const name of ["tauri.prod.conf.json", "tauri.windows.conf.json", "tauri.macos.conf.json"]) {
      expect(json(name).build?.windows).toBeUndefined()
    }
  })

  it("carries no NSIS configuration", () => {
    for (const name of ["tauri.conf.json", "tauri.prod.conf.json", "tauri.windows.conf.json"]) {
      expect(json(name).bundle.windows?.nsis).toBeUndefined()
    }
  })
})

describe("installer fragment", () => {
  it("installs only into Program Files under the product name", () => {
    expect(FRAGMENT).toContain(
      '<SetDirectory Id="INSTALLDIR" Value="[ProgramFiles64Folder][ProductName]" Sequence="both" />',
    )
  })

  it("stops running engines, with their helpers, before the old product or its files go", () => {
    expect(commandOf("EllmgateStopEngines")).toBe('"[System64Folder]taskkill.exe" /F /T /IM ellmgate-engine.exe')
    expect(sequenced("EllmgateStopEngines")).toBe(
      '<Custom Action="EllmgateStopEngines" Before="RemoveExistingProducts" />',
    )
  })

  it("runs every action elevated and deferred through the quiet exec helper", () => {
    const actions = [...FRAGMENT.matchAll(/<CustomAction [^>]*\/>/g)].map((match) => match[0])
    expect(actions.length).toBe(14)
    for (const action of actions) {
      expect(action).toContain('BinaryKey="WixCA" DllEntry="WixQuietExec64" Execute="deferred" Impersonate="no"')
    }
  })

  it("verifies owners before and after restricting the folder, and fails the install if either check fails", () => {
    const before = commandOf("EllmgateVerifyOwnersBefore")
    expect(before).toBe(commandOf("EllmgateVerifyOwnersAfter"))
    for (const sid of ["S-1-5-18", "S-1-5-32-544", "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464"]) {
      expect(before).toContain(sid)
    }
    expect(before).toContain("GetOwner($sidType)")
    expect(before).toContain("-Recurse")
    expect(before).not.toMatch(/\[(?!System64Folder\]|INSTALLDIR\])/)
    expect(commandOf("EllmgateRestrictFolder")).toContain(
      "/inheritance:r /grant:r *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F *S-1-5-32-545:(OI)(CI)RX /T /Q",
    )
    expect(commandOf("EllmgateRestrictFolder")).not.toContain(" /C")
    for (const id of ["EllmgateVerifyOwnersBefore", "EllmgateRestrictFolder", "EllmgateVerifyOwnersAfter"]) {
      expect(FRAGMENT).toContain(quietExecAction(id))
    }
    expect(sequenced("EllmgateVerifyOwnersBefore")).toContain('Before="InstallFiles"')
    expect(sequenced("EllmgateRestrictFolder")).toContain('After="InstallFiles"')
    expect(sequenced("EllmgateVerifyOwnersAfter")).toContain('After="EllmgateRestrictFolder"')
  })

  it("creates the machine log folder under ProgramData and keeps it, with its logs, on uninstall", () => {
    expect(FRAGMENT).toMatch(
      /<DirectoryRef Id="TARGETDIR">\s*<Directory Id="CommonAppDataFolder">\s*<Directory Id="EllmgateMachineDataDir" Name="Ellmgate">/,
    )
    const component = componentBlock("EllmgateMachineLogs")
    expect(FRAGMENT).toMatch(
      /<Directory Id="EllmgateMachineLogsDir" Name="logs">\s*<Component Id="EllmgateMachineLogs" /,
    )
    expect(component).toContain('Win64="yes" Permanent="yes" KeyPath="yes"')
    expect(component).toContain("<CreateFolder />")
    expect(component).not.toContain("Directory=")
    expect(groupBlock()).toContain('<ComponentRef Id="EllmgateMachineLogs" />')
    expect(FRAGMENT).not.toContain("RemoveFolder")
  })

  it("creates the machine data folder with the protected access list the enrolment policy MSI uses", () => {
    const component = componentBlock("EllmgateMachineData")
    expect(FRAGMENT).toMatch(
      /<Directory Id="EllmgateMachineDataDir" Name="Ellmgate">\s*<Component Id="EllmgateMachineData" /,
    )
    expect(component).toContain('Win64="yes" Permanent="yes" KeyPath="yes"')
    expect(component.replace(/\s+/g, " ")).toContain(
      [startTag("CreateFolder"), machineDataPermission(), endTag("CreateFolder")].join(" "),
    )
    expect(component.match(/<PermissionEx /g)?.length).toBe(1)
    expect(component).not.toContain("Directory=")
    expect(groupBlock()).toContain('<ComponentRef Id="EllmgateMachineData" />')
    const enrolment = readFileSync(
      path.join(REPO_ROOT, "packaging/mdm/windows/wix/EllmgateEnrollmentPolicy.wxs"),
      "utf8",
    )
    expect(enrolment).toContain(machineDataPermission())
  })

  it("checks after the folders exist that the machine data folder is protected and only administrators can write it", () => {
    const check = commandOf("EllmgateVerifyMachineDataAcl")
    for (const fragment of [
      "'[EllmgateMachineDataDir].'",
      "if (-not $info.Exists) { exit 1 }",
      "-band 0x400",
      "AreAccessRulesProtected",
      "GetOwner($sidType)",
      "GetAccessRules($true, $true, $sidType)",
      "-band 0x500D0156",
      "S-1-5-18",
      "S-1-5-32-544",
      "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464",
    ]) {
      expect(check).toContain(fragment)
    }
    expect(check).not.toMatch(/\[(?!System64Folder\]|EllmgateMachineDataDir\])/)
    expect(FRAGMENT).toContain(
      '<CustomAction Id="EllmgateVerifyMachineDataAcl" BinaryKey="WixCA" DllEntry="WixQuietExec64" Execute="deferred" Impersonate="no" Return="check" />',
    )
    expect(sequenced("EllmgateVerifyMachineDataAcl")).toBe(
      '<Custom Action="EllmgateVerifyMachineDataAcl" After="EllmgateVerifyLogsAfter">NOT REMOVE~="ALL"</Custom>',
    )
    expect(ORDERED_INSTALL.indexOf("EllmgateVerifyMachineDataAcl")).toBe(
      ORDERED_INSTALL.indexOf("EllmgateVerifyLogsAfter") + 1,
    )
  })

  it("locks SID-named top-level log entries held by another account without recursing, deleting or following links", () => {
    const lock = commandOf("EllmgateLockSquattedLogs")
    for (const fragment of [
      "'[EllmgateMachineLogsDir].'",
      "if ($logs.Attributes.value__ -band 0x400) { exit 1 }",
      "$logs.GetFileSystemInfos()",
      String.raw`-notmatch '^S-1-\d+(-\d+)+$'`,
      "if ($entry.Attributes.value__ -band 0x400) { continue }",
      "if ($owner -eq $entry.Name) { continue }",
      "& '[System64Folder]icacls.exe' $entry.FullName /setowner '*S-1-5-32-544' /L /C /Q",
      "& '[System64Folder]icacls.exe' $entry.FullName /reset /L /C /Q",
      "& '[System64Folder]icacls.exe' $entry.FullName /inheritance:r /grant:r '*S-1-5-18:F' '*S-1-5-32-544:F' /L /C /Q",
    ]) {
      expect(lock).toContain(fragment)
    }
    expect(lock.indexOf("/setowner")).toBeLessThan(lock.indexOf("/reset"))
    expect(lock.indexOf("/reset")).toBeLessThan(lock.indexOf("/inheritance:r"))
    expect(lock.indexOf("-band 0x400) { continue }")).toBeLessThan(lock.indexOf("Get-Acl"))
    for (const icacls of lock.split("icacls.exe'").slice(1)) {
      const call = icacls.slice(0, icacls.indexOf("| Out-Null"))
      expect(call).toContain(" /L ")
      expect(call).not.toContain(" /T ")
      expect(call).not.toContain("(OI)")
      expect(call).not.toContain("(CI)")
    }
    for (const forbidden of [".Delete(", "Remove-Item", "/T ", "rd ", "rmdir", "del "]) {
      expect({ forbidden, present: lock.includes(forbidden) }).toEqual({ forbidden, present: false })
    }
    expect(lock).not.toMatch(/\[(?!System64Folder\]|EllmgateMachineLogsDir\])/)
    expect(FRAGMENT).not.toContain("EllmgateSweepLogs")
    expect(FRAGMENT).toContain(
      '<CustomAction Id="EllmgateLockSquattedLogs" BinaryKey="WixCA" DllEntry="WixQuietExec64" Execute="deferred" Impersonate="no" Return="ignore" />',
    )
    expect(sequenced("EllmgateLockSquattedLogs")).toBe(
      '<Custom Action="EllmgateLockSquattedLogs" After="EllmgateVerifyMachineDataAcl">NOT REMOVE~="ALL"</Custom>',
    )
    expect(ORDERED_INSTALL.indexOf("EllmgateLockSquattedLogs")).toBe(
      ORDERED_INSTALL.indexOf("EllmgateVerifyMachineDataAcl") + 1,
    )
  })

  it("gives the machine log folder a protected DACL that lets users only add their own folder", () => {
    expect(commandOf("EllmgateResetLogs")).toBe('"[System64Folder]icacls.exe" "[EllmgateMachineLogsDir]." /reset /L /Q')
    expect(commandOf("EllmgateRestrictLogs")).toBe(
      '"[System64Folder]icacls.exe" "[EllmgateMachineLogsDir]." /inheritance:r /grant:r *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F *S-1-5-32-545:(AD,X,RA) *S-1-3-0:(OI)(CI)(IO)F /L /Q',
    )
    expect(commandOf("EllmgateRestrictLogs")).not.toContain(" /T")
  })

  it("refuses a log folder or its parent that is a reparse point or not owned by an administrator", () => {
    const before = commandOf("EllmgateVerifyLogsBefore")
    expect(before).toBe(commandOf("EllmgateVerifyLogsAfter"))
    for (const fragment of [
      "'[EllmgateMachineDataDir].'",
      "'[EllmgateMachineLogsDir].'",
      "S-1-5-18",
      "S-1-5-32-544",
      "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464",
      "-band 0x400",
      "GetOwner($sidType)",
      "exit 1",
    ]) {
      expect(before).toContain(fragment)
    }
    expect(before).not.toContain("-Recurse")
    expect(before).not.toMatch(/\[(?!System64Folder\]|EllmgateMachineDataDir\]|EllmgateMachineLogsDir\])/)
    for (const id of [
      "EllmgateVerifyLogsBefore",
      "EllmgateResetLogs",
      "EllmgateRestrictLogs",
      "EllmgateVerifyLogsAfter",
    ]) {
      expect(FRAGMENT).toContain(quietExecAction(id))
    }
    expect(sequenced("EllmgateVerifyLogsBefore")).toContain('Before="CreateFolders">NOT REMOVE~="ALL"')
    expect(sequenced("EllmgateResetLogs")).toContain('After="CreateFolders">NOT REMOVE~="ALL"')
    expect(sequenced("EllmgateRestrictLogs")).toContain('After="EllmgateResetLogs">NOT REMOVE~="ALL"')
    expect(sequenced("EllmgateVerifyLogsAfter")).toContain('After="EllmgateRestrictLogs">NOT REMOVE~="ALL"')
    expect(ORDERED_INSTALL.indexOf("EllmgateVerifyLogsAfter")).toBeLessThan(ORDERED_INSTALL.indexOf("InstallFiles"))
  })

  it("installs the sandbox firewall component after the folder is locked down and removes it on uninstall", () => {
    expect(commandOf("EllmgateInstallFirewall")).toBe('"[INSTALLDIR]ellmgate-sandbox.exe" install-firewall')
    expect(commandOf("EllmgateRemoveFirewall")).toBe('"[INSTALLDIR]ellmgate-sandbox.exe" uninstall-firewall')
    expect(sequenced("EllmgateInstallFirewall")).toContain('After="EllmgateVerifyOwnersAfter">NOT REMOVE~="ALL"')
    expect(sequenced("EllmgateRemoveFirewall")).toContain(
      'Before="RemoveFiles">REMOVE~="ALL" AND NOT UPGRADINGPRODUCTCODE',
    )
  })

  it("sets up the sandbox accounts after the firewall component and removes them before it", () => {
    expect(commandOf("EllmgateInstallAccounts")).toBe('"[INSTALLDIR]ellmgate-sandbox.exe" install-account')
    expect(commandOf("EllmgateRemoveAccounts")).toBe('"[INSTALLDIR]ellmgate-sandbox.exe" uninstall-account')
    expect(sequenced("EllmgateInstallAccounts")).toBe(
      '<Custom Action="EllmgateInstallAccounts" After="EllmgateInstallFirewall">NOT REMOVE~="ALL"</Custom>',
    )
    expect(sequenced("EllmgateRemoveAccounts")).toBe(
      '<Custom Action="EllmgateRemoveAccounts" Before="EllmgateRemoveFirewall">REMOVE~="ALL" AND NOT UPGRADINGPRODUCTCODE</Custom>',
    )
  })

  it("logs a failed sandbox setup step and finishes the install without it", () => {
    for (const action of [
      '<CustomAction Id="EllmgateInstallFirewall" BinaryKey="WixCA" DllEntry="WixQuietExec64" Execute="deferred" Impersonate="no" Return="ignore" />',
      '<CustomAction Id="EllmgateRemoveFirewall" BinaryKey="WixCA" DllEntry="WixQuietExec64" Execute="deferred" Impersonate="no" Return="ignore" />',
      '<CustomAction Id="EllmgateInstallAccounts" BinaryKey="WixCA" DllEntry="WixQuietExec64" Execute="deferred" Impersonate="no" Return="ignore" />',
      '<CustomAction Id="EllmgateRemoveAccounts" BinaryKey="WixCA" DllEntry="WixQuietExec64" Execute="deferred" Impersonate="no" Return="ignore" />',
    ]) {
      expect(FRAGMENT).toContain(action)
    }
  })

  it("installs only the machine data and logs folders and the install directory value in every edition", () => {
    const components = [...FRAGMENT.matchAll(/<Component Id="([A-Za-z]+)"/g)].map((match) => match[1])
    expect(components).toEqual(["EllmgateMachineData", "EllmgateMachineLogs", "EllmgateMachineInstallDir"])
    expect(FRAGMENT).not.toContain("CurrentControlSet")
  })

  it("orders the sandbox setup the way the MSI validator checks it", () => {
    expect(ORDERED_INSTALL.slice(-3)).toEqual(["EllmgateInstallFirewall", "EllmgateInstallAccounts", "InstallFinalize"])
    expect(ORDERED_UNINSTALL).toEqual([
      "InstallInitialize",
      "EllmgateRemoveAccounts",
      "EllmgateRemoveFirewall",
      "RemoveFiles",
      "InstallFinalize",
    ])
  })
})

describe("MSI branding", () => {
  const base = json("tauri.conf.json").bundle
  const wix = base.windows.wix
  const bitmap = (relative: string) => new Uint8Array(readFileSync(path.join(TAURI, relative)))

  it("replaces the stock WiX banner and dialog pictures with 8-bit brand bitmaps at the sizes WiX draws", () => {
    expect(wix.bannerPath).toBe("installer/wix-banner.bmp")
    expect(wix.dialogImagePath).toBe("installer/wix-dialog.bmp")
    for (const [file, width, height] of [
      [wix.bannerPath, 493, 58],
      [wix.dialogImagePath, 493, 312],
    ] as const) {
      const bytes = bitmap(file)
      expect(readBmpHeader(bytes)).toMatchObject({ width, height, bitsPerPixel: 8, compression: 0 })
      expect(readBmpHeader(bytes).coloursUsed).toBeLessThanOrEqual(256)
      expect(bytes.byteLength).toBeLessThan(200 * 1024)
    }
  })

  it("keeps the text areas white and puts the brand on the Deep Navy panel of the welcome dialog", () => {
    const dialog = bitmap(wix.dialogImagePath)
    expect(bmpPixel(dialog, 4, 4)).toEqual([0x07, 0x11, 0x1f])
    expect(bmpPixel(dialog, 163, 300)).toEqual([0x07, 0x11, 0x1f])
    for (const [x, y] of [
      [164, 0],
      [300, 150],
      [492, 311],
    ] as const) {
      expect(bmpPixel(dialog, x, y)).toEqual([255, 255, 255])
    }
    const banner = bitmap(wix.bannerPath)
    for (const [x, y] of [
      [0, 0],
      [200, 29],
      [400, 57],
    ] as const) {
      expect(bmpPixel(banner, x, y)).toEqual([255, 255, 255])
    }
  })

  it("names VINDCOM, the product home page and the licence page in the release and development MSIs", () => {
    expect(base.publisher).toBe("VINDCOM")
    expect(base.homepage).toBe("https://ellmgate.ai")
    expect(base.copyright).toBe("Copyright © 2025–2026 VINDCOM. All rights reserved.")
    expect(base.licenseFile).toBe("installer/licence.txt")
    expect(path.extname(base.licenseFile)).not.toBe(".rtf")
    expect(existsSync(path.join(TAURI, base.licenseFile))).toBe(true)
    for (const overlay of ["tauri.prod.conf.json", "tauri.windows.conf.json"]) {
      const bundle = json(overlay).bundle
      for (const key of ["publisher", "homepage", "copyright", "licenseFile"]) {
        expect(bundle[key]).toBeUndefined()
      }
      expect(bundle.windows?.wix?.bannerPath).toBeUndefined()
      expect(bundle.windows?.wix?.dialogImagePath).toBeUndefined()
    }
  })
})
