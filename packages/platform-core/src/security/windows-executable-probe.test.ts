import { describe, expect, it } from "bun:test"
import { WindowsExecutableProbe } from "./windows-executable-probe"

type Entry = { readonly directory: boolean; readonly link: boolean }

function inspector(entries: Record<string, Entry>): WindowsExecutableProbe.Inspect {
  const known = new Map(Object.entries(entries).map(([key, value]) => [key.toLowerCase(), value]))
  return (target) => {
    const entry = known.get(target.toLowerCase())
    if (!entry) return undefined
    return { isDirectory: () => entry.directory, isFile: () => !entry.directory, isSymbolicLink: () => entry.link }
  }
}

function installedOn(folder: string): WindowsExecutableProbe.Inspect {
  return inspector({
    [folder]: { directory: true, link: false },
    [`${folder}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`]: { directory: false, link: false },
  })
}

describe("WindowsExecutableProbe.windowsDirectory", () => {
  it("takes the Windows folder from SystemRoot rather than assuming the C: drive", () => {
    expect(WindowsExecutableProbe.windowsDirectory({ SystemRoot: "D:\\Windows" }, installedOn("D:\\Windows"))).toBe(
      "D:\\Windows",
    )
    expect(WindowsExecutableProbe.windowsDirectory({ windir: "C:\\WINDOWS" }, installedOn("C:\\WINDOWS"))).toBe(
      "C:\\WINDOWS",
    )
  })

  it("derives powershell.exe from that folder", () => {
    expect(WindowsExecutableProbe.powershellPath("D:\\Windows")).toBe(
      "D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    )
  })

  it("refuses a missing, malformed or nested folder", () => {
    for (const env of [
      {},
      { SystemRoot: "" },
      { SystemRoot: "Windows" },
      { SystemRoot: "C:\\Users\\me\\Windows" },
      { SystemRoot: "\\\\server\\Windows" },
      { SystemRoot: "C:\\Windows\\" },
      { SystemRoot: "C:/Windows" },
    ]) {
      expect(() => WindowsExecutableProbe.windowsDirectory(env, installedOn("C:\\Windows"))).toThrow(
        WindowsExecutableProbe.ProbeRefusedError,
      )
    }
  })

  it("refuses a drive-root folder that is not the Windows folder", () => {
    expect(() =>
      WindowsExecutableProbe.windowsDirectory({ SystemRoot: "C:\\Planted" }, installedOn("C:\\Planted")),
    ).toThrow(/drive-root Windows folder/)
  })

  it("refuses when SystemRoot and windir disagree", () => {
    expect(() =>
      WindowsExecutableProbe.windowsDirectory(
        { SystemRoot: "D:\\Windows", windir: "C:\\Windows" },
        installedOn("D:\\Windows"),
      ),
    ).toThrow(/disagree/)
    expect(
      WindowsExecutableProbe.windowsDirectory(
        { SystemRoot: "C:\\Windows", windir: "c:\\windows" },
        installedOn("C:\\Windows"),
      ),
    ).toBe("C:\\Windows")
  })

  it("refuses a folder or powershell.exe that is missing or a link", () => {
    expect(() => WindowsExecutableProbe.windowsDirectory({ SystemRoot: "C:\\Windows" }, inspector({}))).toThrow(
      WindowsExecutableProbe.ProbeRefusedError,
    )
    expect(() =>
      WindowsExecutableProbe.windowsDirectory(
        { SystemRoot: "C:\\Windows" },
        inspector({
          "C:\\Windows": { directory: true, link: true },
          "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe": { directory: false, link: false },
        }),
      ),
    ).toThrow(/link/)
    expect(() =>
      WindowsExecutableProbe.windowsDirectory(
        { SystemRoot: "C:\\Windows" },
        inspector({
          "C:\\Windows": { directory: true, link: false },
          "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe": { directory: false, link: true },
        }),
      ),
    ).toThrow(/link/)
  })
})

const windowsHost = process.platform === "win32" ? describe : describe.skip

windowsHost("WindowsExecutableProbe on a real Windows host", () => {
  it("finds this machine's Windows folder from the process environment", () => {
    const folder = WindowsExecutableProbe.windowsDirectory(process.env)
    expect(folder).toMatch(/^[A-Za-z]:\\Windows$/i)
  })
})
