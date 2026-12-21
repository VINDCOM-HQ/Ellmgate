import { afterEach, describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { GATEWAY_FEATURE_MARKERS } from "../stack/launch"
import {
  ENGINE_FEATURE_GUARDS,
  engineProfile,
  engineStateFolder,
  machineEnrolmentPaths,
  principalAccountEnv,
  probeHome,
} from "./launch"

const repoRoot = join(import.meta.dir, "..", "..", "..", "..")
const engineSrc = join(repoRoot, "packages", "ellmgate-engine", "crates", "ellmgate-engine", "src")

describe("machineEnrolmentPaths", () => {
  it("names the machine enrolment documents the engine trusts ahead of the conformance console", () => {
    expect(machineEnrolmentPaths("win32", "D:\\ProgramData")).toEqual([
      join("D:\\ProgramData", "ellmgate", "Machine", "enrollment-record.json"),
    ])
    expect(machineEnrolmentPaths("linux", "")).toEqual([
      "/etc/ellmgate/enrollment.json",
      "/etc/ellmgate/enrollment-record.json",
    ])
    expect(machineEnrolmentPaths("darwin", "")).toContain("/Library/Managed Preferences/com.ellmgate.enrollment.plist")
  })
})

const scratches: ScratchDir[] = []

afterEach(() => {
  for (const scratch of scratches.splice(0)) removeScratchDirSync(scratch)
})

describe("engine test home", () => {
  it("gives the feature probe its own test home", () => {
    expect(probeHome("/probe").ELLMGATE_TEST_HOME).toBe("/probe")
  })

  it("places the engine state folder in the per-OS user root under the profile home", () => {
    expect(engineStateFolder("/p", "linux")).toBe(join("/p", "home", ".local", "share", "ellmgate", "state"))
    expect(engineStateFolder("/p", "darwin")).toBe(
      join("/p", "home", "Library", "Application Support", "ellmgate", "state"),
    )
    expect(engineStateFolder("/p", "win32")).toBe(join("/p", "home", "AppData", "Local", "Ellmgate", "state"))
  })

  it("points the engine at the profile home and keeps the clock file in its state folder", () => {
    const scratch = createScratchDirSync("ellmgate-conformance-launch")
    scratches.push(scratch)
    const profile = engineProfile({
      stateDir: scratch.path,
      cellId: "community",
      consoleUrl: "http://127.0.0.1:1",
      gatewayUrl: "http://127.0.0.1:2",
      trustAnchor: "anchor",
      clockOffsetMs: 0,
    })
    expect(profile.env.ELLMGATE_TEST_HOME).toBe(join(profile.root, "home"))
    expect(profile.env.ELLMGATE_MANAGED_CONFIG_DIR).toBe(join(profile.root, "managed"))
    expect(profile.env.ELLMGATE_ALLOW_LOCAL_HTTP).toBe("true")
    expect(profile.env.ELLMGATE_ENV).toBe("development")
    expect(profile.clockFile).toBe(join(engineStateFolder(profile.root), "test-clock-offset-ms"))
    expect(profile.env.ELLMGATE_TEST_CLOCK_OFFSET_FILE).toBe(profile.clockFile)
    expect(existsSync(profile.clockFile)).toBe(true)
  })

  it.each(["https://127.0.0.1:2", "http://localhost:2", "http://192.0.2.2:2"])(
    "does not opt into plaintext for Gateway %s",
    (gatewayUrl) => {
      const scratch = createScratchDirSync("ellmgate-conformance-launch")
      scratches.push(scratch)
      const profile = engineProfile({
        stateDir: scratch.path,
        cellId: "community",
        consoleUrl: "http://127.0.0.1:1",
        gatewayUrl,
        trustAnchor: "anchor",
        clockOffsetMs: 0,
      })
      expect(profile.env.ELLMGATE_ALLOW_LOCAL_HTTP).toBeUndefined()
    },
  )
})

describe("principalAccountEnv", () => {
  const accountVariables = ["USERNAME", "USER", "LOGNAME"]

  it("gives a principal's engine its own operating-system account, so its device is not the owner's", () => {
    const env = principalAccountEnv("community.audit.device-pep-recorded:run1:auditee")
    expect(Object.keys(env).sort()).toEqual([...accountVariables].sort())
    const names = new Set(Object.values(env))
    expect(names.size).toBe(1)
    expect([...names][0]).toMatch(/^conformance-[0-9a-f]{16}$/)
  })

  it("names one account per principal and keeps it stable for the same principal", () => {
    const first = principalAccountEnv("case:run1:auditee")
    expect(principalAccountEnv("case:run1:auditee")).toEqual(first)
    expect(principalAccountEnv("case:run1:other").USERNAME).not.toBe(first.USERNAME)
    expect(principalAccountEnv("case:run2:auditee").USERNAME).not.toBe(first.USERNAME)
  })

  it("is read by the engine only through the development account variables", () => {
    const config = readFileSync(join(engineSrc, "config.rs"), "utf8")
    expect(config).toContain('["USER", "LOGNAME", "USERNAME"]')
    expect(readFileSync(join(engineSrc, "audit.rs"), "utf8")).toContain("crate::config::os_account_name()")
  })
})

describe("conformance build feature checks", () => {
  it("probes each engine feature through the start guard the engine runs before any subcommand", () => {
    const guards = [
      readFileSync(join(engineSrc, "test_clock_start_guard.rs"), "utf8"),
      readFileSync(join(engineSrc, "test_storage_guard.rs"), "utf8"),
      readFileSync(join(engineSrc, "lib.rs"), "utf8"),
    ].join("\n")
    expect(Object.keys(ENGINE_FEATURE_GUARDS).sort()).toEqual(["insecure-test-storage", "test-clock"])
    for (const guard of Object.values(ENGINE_FEATURE_GUARDS)) {
      for (const name of Object.keys(guard("/probe")).filter((key) => key.startsWith("ELLMGATE_REQUIRE_")))
        expect(guards).toContain(`"${name}"`)
    }
    expect(guards).toMatch(
      /ensure_required_test_clock\(\)\?;\s*test_storage_guard::ensure_required_test_storage\(\)\?;/,
    )
  })

  it("marks a gateway test-clock build by a string compiled only into the test-clock module", () => {
    const clock = readFileSync(join(repoRoot, "packages", "gateway", "crates", "core", "src", "clock.rs"), "utf8")
    const marker = GATEWAY_FEATURE_MARKERS["test-clock"]
    expect(marker).toBe("ELLMGATE_TEST_CLOCK_OFFSET_FILE")
    const gated = /#\[cfg\(feature = "test-clock"\)\]\s*pub mod test_clock \{/.exec(clock)
    expect(gated).not.toBeNull()
    const start = gated?.index ?? -1
    const end = /\r?\n\}\r?\n/.exec(clock.slice(start))
    const quoted = `"${marker}"`
    expect(clock.indexOf(quoted)).toBeGreaterThan(start)
    expect(clock.indexOf(quoted)).toBeLessThan(start + (end?.index ?? 0))
    expect(clock.lastIndexOf(quoted)).toBe(clock.indexOf(quoted))
  })
})
