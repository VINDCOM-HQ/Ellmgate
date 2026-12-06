import { describe, expect, it } from "bun:test"
import { checkBinaryVersions, reportedVersion, VERSIONED_BINARIES, versionProblems } from "./binary-versions"

describe("reportedVersion", () => {
  it("reads a bare version and a clap-style name and version", () => {
    expect(reportedVersion("0.1.0+local\n")).toBe("0.1.0+local")
    expect(reportedVersion("\nellmgate-netproxy 0.0.0\r\n")).toBe("0.0.0")
    expect(reportedVersion("")).toBe("")
  })
})

describe("VERSIONED_BINARIES", () => {
  it("checks every shipped Windows sidecar, the network proxy and sandbox helper included", () => {
    expect([...VERSIONED_BINARIES].sort()).toEqual([
      "ellmgate-engine",
      "ellmgate-netproxy",
      "ellmgate-sandbox",
      "ellmgate-tui",
    ])
  })
})

describe("versionProblems", () => {
  it("lists every binary that does not report the product version", () => {
    expect(
      versionProblems("0.1.0", [
        { name: "ellmgate-engine", output: "0.1.0\n" },
        { name: "ellmgate-tui", output: "0.0.0\n" },
      ]),
    ).toEqual(['ellmgate-tui reports "0.0.0" for --version, expected "0.1.0"'])
  })
})

describe("checkBinaryVersions", () => {
  it("runs each binary with --version and fails on a mismatch", async () => {
    const bun = process.execPath
    await expect(checkBinaryVersions(Bun.version, [{ name: "bun", path: bun }])).resolves.toBeUndefined()
    await expect(checkBinaryVersions("9.9.9", [{ name: "bun", path: bun }])).rejects.toThrow("bun reports")
  })

  it("explains a binary that cannot be started", async () => {
    await expect(checkBinaryVersions("1.0.0", [{ name: "missing", path: "/nonexistent/ellmgate" }])).rejects.toThrow(
      "could not be run",
    )
  })
})
