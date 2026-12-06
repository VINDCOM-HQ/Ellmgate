import { afterEach, describe, expect, it } from "bun:test"
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import {
  createScratchDirSync,
  removeScratchDirSync,
  type ScratchDir,
} from "../../packages/platform-core/src/testing/scratch-dir"
import {
  editionCheck,
  MACHINE_DATA_DIRECTORY,
  MACHINE_DATA_SDDL,
  machineDataProblems,
  type MsiExpectation,
  type MsiInspection,
  propertyProblems,
  requireEmptyDirectory,
  serviceRegistryProblems,
} from "./validate-msi"

const scratch: { dir?: ScratchDir } = {}

afterEach(() => {
  removeScratchDirSync(scratch.dir)
  scratch.dir = undefined
})

function freshScratch(): string {
  const dir = createScratchDirSync("validate-msi-")
  scratch.dir = dir
  return dir.path
}

describe("requireEmptyDirectory", () => {
  it("creates a missing output directory", async () => {
    const out = path.join(freshScratch(), "new", "out")
    await requireEmptyDirectory(out)
    expect(existsSync(out)).toBe(true)
  })

  it("accepts an existing empty directory", async () => {
    const out = path.join(freshScratch(), "empty")
    mkdirSync(out)
    await requireEmptyDirectory(out)
    expect(existsSync(out)).toBe(true)
  })

  it("refuses a directory that already holds files and leaves them in place", async () => {
    const out = path.join(freshScratch(), "used")
    mkdirSync(out)
    writeFileSync(path.join(out, "keep.txt"), "x")
    await expect(requireEmptyDirectory(out)).rejects.toThrow("must be a new or empty directory")
    expect(existsSync(path.join(out, "keep.txt"))).toBe(true)
  })
})

const SERVICE_KEY = String.raw`SYSTEM\CurrentControlSet\Services\Example`

function inspection(registry: MsiInspection["registry"]): MsiInspection {
  return { properties: {}, sequence: [], customActions: [], upgrades: [], registry, lockPermissions: [], files: [] }
}

describe("serviceRegistryProblems", () => {
  it("accepts a Community MSI that writes only its own install directory value", () => {
    const rows = [
      { root: 2, key: String.raw`Software\VINDCOM\[ProductName]`, name: "InstallDir", value: "[INSTALLDIR]" },
    ]
    expect(serviceRegistryProblems(inspection(rows))).toEqual([])
  })

  it("refuses any machine-wide service registration in the Community MSI", () => {
    const rows = [{ root: 2, key: SERVICE_KEY, name: "TypesSupported", value: "#7" }]
    expect(serviceRegistryProblems(inspection(rows))).toEqual([
      `the Community MSI must not register anything under HKLM\\${SERVICE_KEY}`,
    ])
    const lower = [{ root: 2, key: SERVICE_KEY.toLowerCase(), name: "x", value: "" }]
    expect(serviceRegistryProblems(inspection(lower))).toHaveLength(1)
  })

  it("refuses any Windows service in the Community MSI", () => {
    const services = [{ name: "Example", serviceType: 0x10, startType: 2, startName: "LocalSystem" }]
    expect(serviceRegistryProblems({ ...inspection([]), services })).toEqual([
      "the Community MSI must not install the Example service",
    ])
    expect(serviceRegistryProblems({ ...inspection([]), services: [] })).toEqual([])
  })

  it("is the check a Community build validates with", async () => {
    expect(await editionCheck("community")).toBe(serviceRegistryProblems)
  })
})

const EXPECTED: MsiExpectation = {
  productName: "Ellmgate",
  productVersion: "1.2.3",
  upgradeCode: "1F0FC028-8D83-4F6C-BDAB-F486F23CF7C2",
  manufacturer: "VINDCOM",
  homepage: "https://ellmgate.ai",
}

const PROPERTIES = {
  ALLUSERS: "1",
  ProductName: "Ellmgate",
  ProductVersion: "1.2.3",
  UpgradeCode: "{1F0FC028-8D83-4F6C-BDAB-F486F23CF7C2}",
  Manufacturer: "VINDCOM",
  ARPURLINFOABOUT: "https://ellmgate.ai",
} as const

function withProperties(properties: Readonly<Record<string, string>>): MsiInspection {
  return { ...inspection([]), properties }
}

describe("propertyProblems", () => {
  it("accepts the per-machine Ellmgate MSI from VINDCOM with the product home page", () => {
    expect(propertyProblems(withProperties(PROPERTIES), EXPECTED)).toEqual([])
  })

  it("refuses any other manufacturer", () => {
    expect(propertyProblems(withProperties({ ...PROPERTIES, Manufacturer: "Ellmgate" }), EXPECTED)).toEqual([
      'Manufacturer is "Ellmgate", expected VINDCOM',
    ])
  })

  it("requires the support links that point at the product home page", () => {
    const { ARPURLINFOABOUT: _omitted, ...rest } = PROPERTIES
    expect(propertyProblems(withProperties(rest), EXPECTED)).toEqual([
      "ARPURLINFOABOUT is undefined, expected https://ellmgate.ai",
    ])
  })
})

const DATA_LOCK = { lockObject: MACHINE_DATA_DIRECTORY, table: "CreateFolder", sddl: MACHINE_DATA_SDDL, condition: "" }

function withLocks(lockPermissions: MsiInspection["lockPermissions"]): MsiInspection {
  return { ...inspection([]), lockPermissions }
}

describe("machineDataProblems", () => {
  it("accepts the machine data folder created with the protected access list", () => {
    expect(machineDataProblems(withLocks([DATA_LOCK]))).toEqual([])
  })

  it("refuses a missing, conditional, inherited or duplicated access list", () => {
    const refused = [
      [],
      [{ ...DATA_LOCK, condition: "INSTALLED" }],
      [{ ...DATA_LOCK, sddl: MACHINE_DATA_SDDL.replace("D:PAI", "D:AI") }],
      [{ ...DATA_LOCK, sddl: `${MACHINE_DATA_SDDL}(A;OICI;FA;;;BU)` }],
      [{ ...DATA_LOCK, lockObject: "EllmgateMachineLogsDir" }],
      [DATA_LOCK, { ...DATA_LOCK, sddl: "D:PAI(A;OICI;FA;;;WD)" }],
    ] as const
    for (const locks of refused) {
      expect(machineDataProblems(withLocks(locks))).toEqual([
        `the machine data folder must be created with exactly the access list ${MACHINE_DATA_SDDL}`,
      ])
    }
  })
})
