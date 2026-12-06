import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { REPO_ROOT } from "@ellmgate-ai/script"
import { packageUnits } from "./build-linux"
import { LEGACY_IDENTITY, LEGACY_VERSION, legacyUnit } from "./legacy-linux-package"
import { BASE_RPM_REQUIRES } from "./linux-layout"
import { debVersion } from "./versions"

const PATHS = {
  engine: "/b/engine",
  tui: "/b/tui",
  netproxy: "/b/netproxy",
  logdir: "/b/ellmgate-logdir",
  "selinux-module": "/b/ellmgate_logdir.pp",
  desktop: "/b/desktop",
}

describe("legacy single-package fixture", () => {
  const legacy = legacyUnit(PATHS, REPO_ROOT)
  const [base, desktop] = packageUnits(["base", "desktop"], PATHS, REPO_ROOT)

  it("is the single ellmgate package at a version below every split release", () => {
    expect(LEGACY_IDENTITY.name).toBe("ellmgate")
    expect(LEGACY_VERSION).toBe("0.0.1")
    expect(Bun.semver.order(LEGACY_VERSION, "0.1.0")).toBe(-1)
    expect(Object.fromEntries(desktop?.debFields(debVersion("0.1.0")) ?? []).Breaks).toBe("ellmgate (<< 0.1.0~)")
  })

  it("holds the base files and the desktop files that moved to ellmgate-desktop", () => {
    const targets = legacy.payload.map((file) => file.target)
    for (const file of base?.payload ?? []) expect(targets).toContain(file.target)
    const moved = (desktop?.payload ?? []).filter((file) => !file.target.startsWith("/usr/share/doc/"))
    for (const file of moved) expect(targets).toContain(file.target)
    expect(targets.some((target) => target.startsWith("/usr/share/doc/ellmgate-desktop/"))).toBe(false)
    expect(new Set(targets).size).toBe(targets.length)
  })

  it("carries the earlier rpm %postun that deleted the machine policy on final erase", () => {
    expect(legacy.rpmScripts.map(([name]) => name)).toEqual(["pre", "preun", "post", "postun"])
    expect(legacy.rpmScripts.at(-1)).toEqual(["postun", "legacy/rpm-postun.sh"])
    expect(legacy.debScripts).toEqual(base?.debScripts ?? [])
  })

  it("removes the SELinux module its %post loaded when it is finally erased, never on an upgrade", () => {
    const postun = readFileSync(path.join(REPO_ROOT, "packaging/linux/legacy/rpm-postun.sh"), "utf8")
    const finalErase = 'if [ "${1:-0}" -eq 0 ]; then'
    expect(legacy.rpmScripts.find(([name]) => name === "post")).toEqual(["post", "rpm/post.sh"])
    expect(postun).toContain("MODULE=ellmgate_logdir")
    expect(postun.slice(postun.indexOf(finalErase))).toMatch(/semodule -r "\$MODULE"/)
    expect(postun.indexOf("semodule -r")).toBeGreaterThan(postun.indexOf(finalErase))
    expect(postun.match(/semodule -r/g)?.length).toBe(1)
  })

  it("depends on the GUI libraries in the deb, as the single package did, and only on the base requirements in the rpm", () => {
    expect(legacy.debFields("0.0.1-1")[0]?.[1]).toContain("libwebkit2gtk-4.1-0")
    expect(legacy.formats).toEqual(["deb", "rpm"])
    expect(legacy.rpmRequires).toEqual(BASE_RPM_REQUIRES)
  })
})
