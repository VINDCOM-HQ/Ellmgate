import { describe, expect, it } from "bun:test"
import fs from "node:fs"
import { ReleaseExecutable } from "./release-executable"
import { UntrustedPathError } from "./protected-path"

const TI = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464"
const ROOT_SDDL = `O:${TI}D:PAI(A;;LC;;;AU)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1200a9;;;BU)`
const FOLDER_SDDL = `O:${TI}D:PAI(A;;0x1301bf;;;SY)(A;;0x1301bf;;;BA)(A;;0x1200a9;;;BU)(A;;FA;;;${TI})`
const FILE_SDDL = "O:BAD:AI(A;ID;FA;;;SY)(A;ID;FA;;;BA)(A;ID;0x1200a9;;;BU)"
const OPEN_SDDL = "O:BAD:AI(A;ID;FA;;;SY)(A;ID;FA;;;BA)(A;ID;0x1301bf;;;BU)"

type Overrides = Partial<ReleaseExecutable.Deps>

function deps(platform: NodeJS.Platform, overrides: Overrides = {}): ReleaseExecutable.Deps {
  return {
    platform,
    inspect: () => ({ mode: 0o100755 }),
    readUidMap: () => "         0          0 4294967295\n",
    codesign: () => ({ status: 0 }),
    powershell: async () => "",
    ...overrides,
  }
}

function probe(lines: string[]): () => Promise<string> {
  return async () => lines.join("\r\n")
}

const WINDOWS_OK = [
  "ROOT\tC:\\",
  "DRIVE\tFixed",
  `D\t0\t${ROOT_SDDL}\tC:\\`,
  `D\t0\t${FOLDER_SDDL}\tC:\\Program Files`,
  `D\t0\t${FOLDER_SDDL}\tC:\\Program Files\\Ellmgate`,
  `F\t0\t${FILE_SDDL}\tC:\\Program Files\\Ellmgate\\ellmgate-engine.exe`,
]

describe("ReleaseExecutable install locations", () => {
  it("uses the root-owned machine folder on macOS and /usr/bin on Linux", () => {
    expect(ReleaseExecutable.MACOS_INSTALL_DIR).toBe("/Library/Application Support/ellmgate/bin")
    expect(ReleaseExecutable.LINUX_INSTALL_DIR).toBe("/usr/bin")
  })

  it("pins the release team without pinning an identifier, as the Rust check does", () => {
    const requirement = ReleaseExecutable.releaseTeamRequirement()
    expect(requirement).toBe(
      'anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] /* exists */ and certificate leaf[subject.OU] = "5KNVDF7A39"',
    )
  })
})

describe("ReleaseExecutable.trustedPath on macOS", () => {
  it("accepts the protected, release-signed engine in the machine folder", async () => {
    const seen: string[][] = []
    const path = await ReleaseExecutable.trustedPath(
      "ellmgate-engine",
      deps("darwin", {
        codesign: (args) => {
          seen.push(args)
          return { status: 0 }
        },
      }),
    )
    expect(path).toBe("/Library/Application Support/ellmgate/bin/ellmgate-engine")
    expect(seen).toEqual([["--verify", "--strict", `-R=${ReleaseExecutable.releaseTeamRequirement()}`, "--", path]])
  })

  it("refuses an engine the release team did not sign", async () => {
    const attempt = ReleaseExecutable.trustedPath(
      "ellmgate-engine",
      deps("darwin", { codesign: () => ({ status: 3 }) }),
    )
    await expect(attempt).rejects.toThrow(ReleaseExecutable.NOT_INSTALLED)
  })

  it("refuses an engine whose folder chain is not protected, before any signature check", async () => {
    const signed: string[] = []
    const attempt = ReleaseExecutable.trustedPath(
      "ellmgate-engine",
      deps("darwin", {
        inspect: () => {
          throw new UntrustedPathError("/Library is writable by group or other users")
        },
        codesign: (args) => {
          signed.push(args.join(" "))
          return { status: 0 }
        },
      }),
    )
    await expect(attempt).rejects.toThrow(/writable by group or other users/)
    expect(signed).toEqual([])
  })

  it("refuses an engine that is not executable or is missing", async () => {
    await expect(
      ReleaseExecutable.trustedPath("ellmgate-engine", deps("darwin", { inspect: () => ({ mode: 0o100644 }) })),
    ).rejects.toThrow(/not marked executable/)
    const missing = Object.assign(new Error("ENOENT"), { code: "ENOENT" })
    await expect(
      ReleaseExecutable.trustedPath(
        "ellmgate-engine",
        deps("darwin", {
          inspect: () => {
            throw missing
          },
        }),
      ),
    ).rejects.toThrow(/not installed/)
  })
})

describe("ReleaseExecutable.trustedPath on Linux", () => {
  it("accepts the protected engine in /usr/bin without a signature check", async () => {
    const signed: string[] = []
    const path = await ReleaseExecutable.trustedPath(
      "ellmgate-tui",
      deps("linux", {
        codesign: (args) => {
          signed.push(args.join(" "))
          return { status: 0 }
        },
      }),
    )
    expect(path).toBe("/usr/bin/ellmgate-tui")
    expect(signed).toEqual([])
  })

  it("refuses inside a user namespace, as the Rust check does", async () => {
    const attempt = ReleaseExecutable.trustedPath("ellmgate-engine", deps("linux", { readUidMap: () => "0 1000 1\n" }))
    await expect(attempt).rejects.toThrow(/user namespace/)
  })
})

describe("ReleaseExecutable.trustedPath on Windows", () => {
  it("accepts the engine the MSI installs in Program Files", async () => {
    const path = await ReleaseExecutable.trustedPath(
      "ellmgate-engine",
      deps("win32", { powershell: probe(WINDOWS_OK) }),
    )
    expect(path).toBe("C:\\Program Files\\Ellmgate\\ellmgate-engine.exe")
  })

  it("asks only for the fixed engine or terminal client name", async () => {
    const scripts: string[] = []
    await ReleaseExecutable.trustedPath(
      "ellmgate-engine",
      deps("win32", {
        powershell: async (script) => {
          scripts.push(script)
          return WINDOWS_OK.join("\n")
        },
      }),
    )
    expect(scripts[0]).toContain("'ellmgate-engine.exe'")
    expect(scripts[0]).toContain("GetFolderPath('ProgramFiles')")
  })

  it("refuses a file other users can write", async () => {
    const lines = [...WINDOWS_OK.slice(0, -1), `F\t0\t${OPEN_SDDL}\tC:\\Program Files\\Ellmgate\\ellmgate-engine.exe`]
    await expect(
      ReleaseExecutable.trustedPath("ellmgate-engine", deps("win32", { powershell: probe(lines) })),
    ).rejects.toThrow(/writable by a non-administrator/)
  })

  it("refuses a folder that other users can write into", async () => {
    const lines = WINDOWS_OK.map((line) =>
      line.endsWith("\\Ellmgate") ? `D\t0\t${OPEN_SDDL}\tC:\\Program Files\\Ellmgate` : line,
    )
    await expect(
      ReleaseExecutable.trustedPath("ellmgate-engine", deps("win32", { powershell: probe(lines) })),
    ).rejects.toThrow(/writable by a non-administrator/)
  })

  it("refuses a reparse point anywhere on the path", async () => {
    const lines = WINDOWS_OK.map((line) => (line.endsWith("\\Ellmgate") ? line.replace("D\t0\t", "D\t1\t") : line))
    await expect(
      ReleaseExecutable.trustedPath("ellmgate-engine", deps("win32", { powershell: probe(lines) })),
    ).rejects.toThrow(/reparse point/)
  })

  it("refuses a path that is not on a local fixed volume", async () => {
    const lines = WINDOWS_OK.map((line) => (line.startsWith("DRIVE") ? "DRIVE\tNetwork" : line))
    await expect(
      ReleaseExecutable.trustedPath("ellmgate-engine", deps("win32", { powershell: probe(lines) })),
    ).rejects.toThrow(/local fixed volume/)
  })

  it("reports a missing engine as not installed", async () => {
    const lines = [...WINDOWS_OK.slice(0, -1), "M\t0\t\tC:\\Program Files\\Ellmgate\\ellmgate-engine.exe"]
    await expect(
      ReleaseExecutable.trustedPath("ellmgate-engine", deps("win32", { powershell: probe(lines) })),
    ).rejects.toThrow(/not installed/)
  })

  it("refuses an answer it cannot read", async () => {
    await expect(
      ReleaseExecutable.trustedPath("ellmgate-engine", deps("win32", { powershell: probe(["garbage"]) })),
    ).rejects.toThrow(ReleaseExecutable.NOT_INSTALLED)
    const shortChain = WINDOWS_OK.filter((line) => !line.endsWith("\\Program Files"))
    await expect(
      ReleaseExecutable.trustedPath("ellmgate-engine", deps("win32", { powershell: probe(shortChain) })),
    ).rejects.toThrow(ReleaseExecutable.NOT_INSTALLED)
  })

  it("refuses when the security probe fails", async () => {
    const failing = async (): Promise<string> => {
      throw new Error("powershell missing")
    }
    await expect(
      ReleaseExecutable.trustedPath("ellmgate-engine", deps("win32", { powershell: failing })),
    ).rejects.toThrow(ReleaseExecutable.NOT_INSTALLED)
  })
})

describe("ReleaseExecutable.trustedPath elsewhere", () => {
  it("refuses an operating system it has no install location for", async () => {
    await expect(ReleaseExecutable.trustedPath("ellmgate-engine", deps("freebsd"))).rejects.toThrow(
      ReleaseExecutable.NOT_INSTALLED,
    )
  })
})

const linuxHost = process.platform === "linux" ? describe : describe.skip

linuxHost("ReleaseExecutable on a real Linux host", () => {
  it("accepts a root-owned system binary and refuses one in a user folder", () => {
    expect(() => ReleaseExecutable.verifyUnixExecutable("/usr/bin/env", ReleaseExecutable.defaultDeps())).not.toThrow()
    if (fs.statSync(process.execPath).uid === 0) return
    expect(() => ReleaseExecutable.verifyUnixExecutable(process.execPath, ReleaseExecutable.defaultDeps())).toThrow()
  })
})

const windowsHost = process.platform === "win32" ? describe : describe.skip

windowsHost("ReleaseExecutable on a real Windows host", () => {
  it("runs the security probe and reports the engine as installed and trusted or as not installed", async () => {
    const outcome = await ReleaseExecutable.trustedPath("ellmgate-engine").then(
      (installed) => ({ installed }),
      (error: unknown) => ({ refused: error instanceof Error ? error.message : String(error) }),
    )
    if ("installed" in outcome) {
      expect(outcome.installed.toLowerCase()).toEndWith("\\ellmgate\\ellmgate-engine.exe")
      return
    }
    expect(outcome.refused).toContain("is not installed at ")
    expect(outcome.refused.toLowerCase()).toContain("\\ellmgate\\ellmgate-engine.exe")
  }, 30_000)
})

function windowsChain(fileName: string): string[] {
  return [...WINDOWS_OK.slice(0, -1), `F\t0\t${FILE_SDDL}\tC:\\Program Files\\Ellmgate\\${fileName}`]
}

function windowsProbeFor(missing: readonly string[] = []): (script: string) => Promise<string> {
  return async (script) => {
    const fileName = /'(ellmgate-[a-z-]+\.exe)'/.exec(script)?.[1] ?? ""
    const lines = windowsChain(fileName)
    if (!missing.includes(fileName)) return lines.join("\n")
    return [...lines.slice(0, -1), `M\t0\t\tC:\\Program Files\\Ellmgate\\${fileName}`].join("\n")
  }
}

describe("ReleaseExecutable engine helpers", () => {
  it("names the helpers the engine looks for beside itself", () => {
    expect(ReleaseExecutable.engineHelpers("darwin")).toEqual(["ellmgate-netproxy"])
    expect(ReleaseExecutable.engineHelpers("linux")).toEqual(["ellmgate-netproxy"])
    expect(ReleaseExecutable.engineHelpers("win32")).toEqual(["ellmgate-netproxy", "ellmgate-sandbox"])
  })

  it("verifies the engine and ellmgate-netproxy in the macOS install folder", async () => {
    const inspected: string[] = []
    const signed: string[] = []
    const engine = await ReleaseExecutable.trustedLaunchPath(
      "ellmgate-engine",
      deps("darwin", {
        inspect: (target) => {
          inspected.push(target)
          return { mode: 0o100755 }
        },
        codesign: (args) => {
          signed.push(args.at(-1) ?? "")
          return { status: 0 }
        },
      }),
    )
    expect(engine).toBe("/Library/Application Support/ellmgate/bin/ellmgate-engine")
    const expected = [
      "/Library/Application Support/ellmgate/bin/ellmgate-engine",
      "/Library/Application Support/ellmgate/bin/ellmgate-netproxy",
    ]
    expect(inspected).toEqual(expected)
    expect(signed).toEqual(expected)
  })

  it("verifies ellmgate-netproxy.exe and ellmgate-sandbox.exe beside the Windows engine", async () => {
    const asked: string[] = []
    const probeFor = windowsProbeFor()
    const engine = await ReleaseExecutable.trustedLaunchPath(
      "ellmgate-engine",
      deps("win32", {
        powershell: async (script) => {
          asked.push(/'(ellmgate-[a-z-]+\.exe)'/.exec(script)?.[1] ?? "")
          return probeFor(script)
        },
      }),
    )
    expect(engine).toBe("C:\\Program Files\\Ellmgate\\ellmgate-engine.exe")
    expect(asked).toEqual(["ellmgate-engine.exe", "ellmgate-netproxy.exe", "ellmgate-sandbox.exe"])
  })

  it("refuses the engine when a helper it needs is missing", async () => {
    await expect(
      ReleaseExecutable.trustedLaunchPath(
        "ellmgate-engine",
        deps("win32", { powershell: windowsProbeFor(["ellmgate-sandbox.exe"]) }),
      ),
    ).rejects.toThrow(/ellmgate-sandbox\.exe.*Install the Ellmgate package from your administrator/)
    const missing = Object.assign(new Error("ENOENT"), { code: "ENOENT" })
    await expect(
      ReleaseExecutable.trustedLaunchPath(
        "ellmgate-engine",
        deps("linux", {
          inspect: (target) => {
            if (target.endsWith("ellmgate-netproxy")) throw missing
            return { mode: 0o100755 }
          },
        }),
      ),
    ).rejects.toThrow(/\/usr\/bin\/ellmgate-netproxy/)
  })

  it("checks only the terminal client itself when launching the terminal client", async () => {
    const inspected: string[] = []
    await ReleaseExecutable.trustedLaunchPath(
      "ellmgate-tui",
      deps("linux", {
        inspect: (target) => {
          inspected.push(target)
          return { mode: 0o100755 }
        },
      }),
    )
    expect(inspected).toEqual(["/usr/bin/ellmgate-tui"])
  })
})
