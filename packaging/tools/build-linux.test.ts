import { afterEach, describe, expect, it } from "bun:test"
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"
import { REPO_ROOT } from "@ellmgate-ai/script"
import {
  buildPackages,
  buildTime,
  checkFormats,
  machineServicesIn,
  packageUnits,
  parseFormats,
  parsePackages,
  pinDirectoryModes,
} from "./build-linux"
import { BASE_RPM_REQUIRES, DIRECTORY_MODE } from "./linux-layout"
import {
  createScratchDirSync,
  removeScratchDirSync,
  type ScratchDir,
} from "../../packages/platform-core/src/testing/scratch-dir"

const BASE = {
  engine: "/b/engine",
  tui: "/b/tui",
  netproxy: "/b/netproxy",
  logdir: "/b/ellmgate-logdir",
  "selinux-module": "/b/ellmgate_logdir.pp",
}

describe("build-linux arguments", () => {
  it("builds both formats and both packages by default, in a fixed order", () => {
    expect(parseFormats(undefined)).toEqual(["deb", "rpm"])
    expect(parsePackages(undefined)).toEqual(["base", "desktop"])
    expect(parseFormats("rpm, deb")).toEqual(["deb", "rpm"])
    expect(parsePackages("desktop,base")).toEqual(["base", "desktop"])
  })

  it("refuses unknown formats and packages", () => {
    expect(() => parseFormats("deb,apk")).toThrow("formats must be deb and/or rpm, not apk")
    expect(() => parsePackages("server")).toThrow("packages must be base and/or desktop, not server")
  })

  it("needs the Desktop binary only for ellmgate-desktop", () => {
    const units = packageUnits(["base"], BASE, REPO_ROOT)
    expect(units.map((unit) => unit.identity.name)).toEqual(["ellmgate"])
    expect(units[0]?.payload.some((file) => file.target === "/usr/bin/ellmgate")).toBe(false)
    expect(() => packageUnits(["desktop"], BASE, REPO_ROOT)).toThrow("--desktop is required")
  })

  it("needs the engine, TUI, netproxy, log folder helper and SELinux module only for the ellmgate package", () => {
    const units = packageUnits(["desktop"], { desktop: "/b/desktop" }, REPO_ROOT)
    expect(units[0]?.payload.find((file) => file.target === "/usr/bin/ellmgate")?.source).toBe(
      path.resolve("/b/desktop"),
    )
    expect(() => packageUnits(["base"], { desktop: "/b/desktop" }, REPO_ROOT)).toThrow("--engine is required")
    const binaries = { engine: BASE.engine, tui: BASE.tui, netproxy: BASE.netproxy }
    expect(() => packageUnits(["base"], { ...binaries, "selinux-module": BASE["selinux-module"] }, REPO_ROOT)).toThrow(
      "--logdir is required",
    )
    expect(() => packageUnits(["base"], { ...binaries, logdir: BASE.logdir }, REPO_ROOT)).toThrow(
      "--selinux-module is required",
    )
  })

  it("gives maintainer scripts only to the ellmgate package", () => {
    const [base, desktop] = packageUnits(["base", "desktop"], { ...BASE, desktop: "/b/desktop" }, REPO_ROOT)
    expect(base?.debScripts.map(([name]) => name)).toEqual(["preinst", "prerm", "postinst", "postrm"])
    expect(base?.rpmScripts.map(([name]) => name)).toEqual(["pre", "preun", "post", "postun"])
    expect(desktop?.debScripts).toEqual([])
    expect(desktop?.rpmScripts).toEqual([])
    expect(Object.fromEntries(desktop?.debFields("0.1.0-1") ?? []).Replaces).toBe("ellmgate (<< 0.1.0~)")
  })
})

describe("package formats", () => {
  const units = packageUnits(["base", "desktop"], { ...BASE, desktop: "/b/desktop" }, REPO_ROOT)

  it("builds ellmgate as a deb and an rpm and ellmgate-desktop as a deb only", () => {
    expect(units.map((unit) => [unit.identity.name, unit.formats])).toEqual([
      ["ellmgate", ["deb", "rpm"]],
      ["ellmgate-desktop", ["deb"]],
    ])
    expect(() => checkFormats(units, ["deb"])).not.toThrow()
    expect(() => checkFormats(units.slice(0, 1), ["deb", "rpm"])).not.toThrow()
  })

  it("refuses to build an ellmgate-desktop rpm, because the Desktop ships for Debian and Ubuntu only", async () => {
    expect(() => checkFormats(units, ["deb", "rpm"])).toThrow("ellmgate-desktop is packaged as deb only, not rpm")
    expect(() => checkFormats(units.slice(1), ["rpm"])).toThrow("ellmgate-desktop is packaged as deb only, not rpm")
    await expect(
      buildPackages({
        version: "1.0.0",
        arch: "x64",
        out: "/b/never-written",
        formats: ["rpm"],
        units: units.slice(1),
        buildTime: new Date("2026-12-06T00:00:00Z"),
      }),
    ).rejects.toThrow("ellmgate-desktop is packaged as deb only")
  })

  it("has no per-EL Desktop build option and gives the base rpm no release suffix", () => {
    const source = readFileSync(path.join(REPO_ROOT, "packaging/tools/build-linux.ts"), "utf8")
    expect(source).not.toContain("desktop-build")
    expect(units[0]?.rpmRequires).toEqual(BASE_RPM_REQUIRES)
    expect(units[0]?.rpmRequires.some((name) => /webkit|webview|gtk/i.test(name))).toBe(false)
  })
})

describe("build time", () => {
  it("dates the AppStream release from SOURCE_DATE_EPOCH when set, so rebuilds match", () => {
    const now = new Date("2026-12-05T10:00:00Z")
    expect(buildTime(undefined, now)).toBe(now)
    expect(buildTime(" ", now)).toBe(now)
    expect(buildTime("1796601600", now).toISOString()).toBe("2026-12-07T00:00:00.000Z")
    expect(() => buildTime("yesterday", now)).toThrow("SOURCE_DATE_EPOCH")
  })
})

describe("staged directory modes", () => {
  const scratch: { dir?: ScratchDir } = {}

  afterEach(() => {
    removeScratchDirSync(scratch.dir)
    scratch.dir = undefined
  })

  it.skipIf(process.platform === "win32")(
    "pins every staged directory to 0755 whatever the builder's umask left, and leaves files alone",
    async () => {
      const dir = createScratchDirSync("ellmgate-stage-modes-")
      scratch.dir = dir
      const root = path.join(dir.path, "stage")
      mkdirSync(path.join(root, "usr/lib/ellmgate"), { recursive: true })
      mkdirSync(path.join(root, "DEBIAN"))
      writeFileSync(path.join(root, "usr/lib/ellmgate/helper"), "", { mode: 0o755 })
      writeFileSync(path.join(root, "DEBIAN/control"), "", { mode: 0o644 })
      for (const folder of ["", "usr", "usr/lib", "usr/lib/ellmgate"]) chmodSync(path.join(root, folder), 0o775)
      chmodSync(path.join(root, "DEBIAN"), 0o700)
      await pinDirectoryModes(root)
      for (const folder of ["", "usr", "usr/lib", "usr/lib/ellmgate", "DEBIAN"]) {
        expect(statSync(path.join(root, folder)).mode & 0o7777).toBe(DIRECTORY_MODE)
      }
      expect(statSync(path.join(root, "usr/lib/ellmgate/helper")).mode & 0o7777).toBe(0o755)
      expect(statSync(path.join(root, "DEBIAN/control")).mode & 0o7777).toBe(0o644)
    },
  )
})

describe("machine services directory", () => {
  let scratch: ScratchDir | undefined

  afterEach(() => {
    removeScratchDirSync(scratch)
    scratch = undefined
  })

  it("finds nothing when no folder is given", async () => {
    expect(await machineServicesIn(undefined)).toEqual([])
  })

  it("pairs each Ellmgate unit with the binary of the same name and ignores other files", async () => {
    scratch = createScratchDirSync("machine-services")
    writeFileSync(path.join(scratch.path, "ellmgate-example-service"), "bin")
    writeFileSync(path.join(scratch.path, "ellmgate-example-service.service"), "[Unit]\n")
    writeFileSync(path.join(scratch.path, "ellmgate-engine"), "bin")
    writeFileSync(path.join(scratch.path, "other.service"), "[Unit]\n")
    expect(await machineServicesIn(scratch.path)).toEqual([
      {
        name: "ellmgate-example-service",
        binary: path.join(scratch.path, "ellmgate-example-service"),
        unit: path.join(scratch.path, "ellmgate-example-service.service"),
      },
    ])
  })

  it("refuses a unit without its binary", async () => {
    scratch = createScratchDirSync("machine-services")
    writeFileSync(path.join(scratch.path, "ellmgate-example-service.service"), "[Unit]\n")
    await expect(machineServicesIn(scratch.path)).rejects.toThrow("has no ellmgate-example-service binary beside it")
  })

  it("puts the services into the base package only", async () => {
    scratch = createScratchDirSync("machine-services")
    writeFileSync(path.join(scratch.path, "ellmgate-example-service"), "bin")
    writeFileSync(path.join(scratch.path, "ellmgate-example-service.service"), "[Unit]\n")
    const services = await machineServicesIn(scratch.path)
    const [base, desktop] = packageUnits(["base", "desktop"], { ...BASE, desktop: "/b/desktop" }, REPO_ROOT, services)
    expect(base?.payload.some((file) => file.target === "/usr/lib/systemd/system/ellmgate-example-service.service")).toBe(
      true,
    )
    expect(desktop?.payload.some((file) => file.target.includes("example-service"))).toBe(false)
    expect(base?.machineUnits).toEqual(["ellmgate-example-service.service"])
    expect(desktop?.machineUnits).toEqual([])
  })
})
