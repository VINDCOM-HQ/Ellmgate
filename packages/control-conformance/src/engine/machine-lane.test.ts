import { describe, expect, it } from "bun:test"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createScratchDirSync, removeScratchDirSync } from "@vindcom/platform-core/testing/scratch-dir"
import { createCertificateAuthority } from "@vindcom/platform-core/testing/test-pki"
import {
  buildArgv,
  cargoDir,
  containerArgv,
  containerName,
  type Docker,
  ENGINE_FEATURES,
  ENTRY,
  laneMarker,
  machineConsoleEndpoint,
  machineLaneAvailability,
  machinePolicy,
  networkFor,
  secretLines,
  SWITCHED_OFF_REASON,
  WINDOWS_PRE_COMMIT_REASON,
  writeRunDir,
} from "./machine-lane"
import { waitServing } from "./machine-session"

function docker(os: string | null): Docker {
  return { run: () => (os === null ? { ok: false, code: 1, output: "" } : { ok: true, code: 0, output: `${os}\n` }) }
}

describe("machine-scope engine lane", () => {
  it("is skipped with a reason on Windows pre-commit, when switched off, without Docker or without Linux containers", () => {
    expect(machineLaneAvailability(docker("linux"), { platform: "win32", preCommit: true })).toEqual({
      available: false,
      reason: WINDOWS_PRE_COMMIT_REASON,
    })
    expect(
      machineLaneAvailability(
        docker("linux"),
        { platform: "linux", preCommit: false },
        { CONFORMANCE_MACHINE_LANE: "off" },
      ),
    ).toEqual({ available: false, reason: SWITCHED_OFF_REASON })
    expect(machineLaneAvailability(docker(null), { platform: "linux", preCommit: false }).available).toBe(false)
    expect(machineLaneAvailability(docker("windows"), { platform: "win32", preCommit: false }).available).toBe(false)
    expect(machineLaneAvailability(docker("linux"), { platform: "win32", preCommit: false })).toEqual({
      available: true,
    })
  })

  it("builds the Community engine without the OS keystore, with test storage and the test clock", () => {
    const argv = buildArgv({ repoRoot: "/repo", cargo: "/cargo", env: {} })
    expect(argv).toContain("/repo:/src:ro")
    expect(argv.slice(argv.indexOf("cargo"))).toEqual([
      "cargo",
      "build",
      "--locked",
      "--manifest-path",
      "/src/packages/ellmgate-engine/Cargo.toml",
      "--bin",
      "ellmgate-engine",
      "--no-default-features",
      "--features",
      ENGINE_FEATURES,
    ])
    expect(ENGINE_FEATURES).toBe("insecure-test-storage,test-clock")
  })

  it("bounds the container build to CARGO_BUILD_JOBS, two by default", () => {
    const jobsOf = (argv: readonly string[]) => argv[argv.indexOf("-e", argv.indexOf("CARGO_INCREMENTAL=0")) + 1]
    const defaulted = buildArgv({ repoRoot: "/repo", cargo: "/cargo", env: {} })
    expect(jobsOf(defaulted)).toBe("CARGO_BUILD_JOBS=2")
    expect(defaulted.indexOf("CARGO_BUILD_JOBS=2")).toBeLessThan(defaulted.indexOf("cargo"))
    expect(jobsOf(buildArgv({ repoRoot: "/repo", cargo: "/cargo", env: { CARGO_BUILD_JOBS: "4" } }))).toBe(
      "CARGO_BUILD_JOBS=4",
    )
    expect(jobsOf(buildArgv({ repoRoot: "/repo", cargo: "/cargo", env: { CARGO_BUILD_JOBS: "lots" } }))).toBe(
      "CARGO_BUILD_JOBS=2",
    )
  })

  it("writes machine policy that pins the console's key and allows no user enrolment", () => {
    const policy = machinePolicy({
      consoleUrl: "http://127.0.0.1:26000",
      deploymentId: "3e7c1a10-0000-4000-8000-000000000101",
      pinnedKey: `k1_${"A".repeat(16)}:${"b".repeat(43)}`,
    })
    expect(policy).toEqual({
      consoleUrl: "http://127.0.0.1:26000",
      expectedDeploymentId: "3e7c1a10-0000-4000-8000-000000000101",
      pinnedKeys: [{ kid: `k1_${"A".repeat(16)}`, publicKey: "b".repeat(43) }],
      allowUserEnrollment: false,
    })
    expect(() =>
      machinePolicy({ consoleUrl: "http://127.0.0.1:1", deploymentId: policy.expectedDeploymentId, pinnedKey: "x" }),
    ).toThrow("kid:publicKey")
  })

  it("writes the fixture CA only into the mounted machine policy and forwards the HTTPS listener port", async () => {
    const scratch = createScratchDirSync("machine-lane-ca")
    try {
      const caFile = join(scratch.path, "root.crt")
      const { certPem } = await createCertificateAuthority("conformance TLS fixture")
      writeFileSync(caFile, certPem.replaceAll("\n", "\r\n"))
      const { consolePort, ...console } = machineConsoleEndpoint("http://127.0.0.1:26000", {
        origin: "https://localhost:26443",
        caFile,
      })
      expect(consolePort).toBe(26443)
      const policy = machinePolicy({
        ...console,
        deploymentId: "3e7c1a10-0000-4000-8000-000000000101",
        pinnedKey: `k1_${"A".repeat(16)}:${"b".repeat(43)}`,
      })
      writeRunDir(scratch.path, policy)
      expect(JSON.parse(readFileSync(join(scratch.path, "enrollment.json"), "utf8"))).toEqual({
        consoleUrl: "https://localhost:26443",
        expectedDeploymentId: "3e7c1a10-0000-4000-8000-000000000101",
        pinnedKeys: [{ kid: `k1_${"A".repeat(16)}`, publicKey: "b".repeat(43) }],
        allowUserEnrollment: false,
        trustedCaCertificates: [certPem],
      })
      const args = containerArgv({
        name: "fixture",
        image: "machine-lane-fixture",
        network: { mode: "forward", publish: 26014 },
        cargo: "/cargo",
        runDir: scratch.path,
        env: { CONSOLE_PORT: String(consolePort) },
      })
      expect(args).toContain(`${scratch.path}:/lane/run:ro`)
      expect(args).toContain("CONSOLE_PORT=26443")
      expect(args.join(" ")).not.toContain("BEGIN CERTIFICATE")
      expect(readFileSync(ENTRY, "utf8")).toContain(
        'install -m 0644 "$LANE_RUN/enrollment.json" /etc/ellmgate/enrollment.json',
      )
      writeFileSync(caFile, "invalid fixture PEM")
      expect(() =>
        machineConsoleEndpoint("http://127.0.0.1:26000", { origin: "https://localhost:26443", caFile }),
      ).toThrow("not valid PEM")
    } finally {
      removeScratchDirSync(scratch)
    }
  })

  it("accepts only an explicit loopback HTTPS fixture origin when loading a private CA", () => {
    const upstream = "http://127.0.0.1:26000"
    expect(machineConsoleEndpoint(upstream)).toEqual({ consoleUrl: upstream, consolePort: 26000 })
    for (const origin of [upstream, "https://console.example.test", "https://localhost:26443/other"]) {
      expect(() => machineConsoleEndpoint(upstream, { origin, caFile: "/unused.pem" })).toThrow("HTTPS origin")
    }
  })

  it("hands the token and the engine password over standard input only, never in argv or the environment", () => {
    const argv = containerArgv({
      name: containerName("abc"),
      image: "ellmgate-controls-machine-lane:1-abc",
      network: networkFor("win32", 26014),
      cargo: "/cargo",
      runDir: "/run",
      env: { CONSOLE_PORT: "26000", GATEWAY_PORT: "26001", ENGINE_PORT: "26014", CLOCK_OFFSET_MS: "0" },
    })
    expect(argv).toContain("127.0.0.1:26014:26014")
    expect(argv).toContain("LANE_BRIDGE=forward")
    expect(argv.join(" ")).not.toContain("egt_")
    expect(secretLines("egt_token", "pw")).toBe("egt_token\npw\n")
    expect(networkFor("linux", 26014)).toEqual({ mode: "host" })
    expect(cargoDir("/state", {})).toEndWith("machine-cargo")
    expect(cargoDir("/state", { CONFORMANCE_MACHINE_CARGO_DIR: "/shared" })).toBe("/shared")
  })

  it("reads the lane's progress markers from the container log", () => {
    const log = 'lane-enrolled {"state":"enrolled"}\nlane-serving\n'
    expect(laneMarker(log, "lane-enrolled")).toBe('{"state":"enrolled"}')
    expect(laneMarker(log, "lane-serving")).toBe("")
    expect(laneMarker(log, "lane-enrol-refused")).toBeNull()
  })

  it("fails when the container exits or the enrolment is refused before the engine serves", async () => {
    let clock = 0
    const deps = {
      healthy: async () => false,
      sleep: async (ms: number) => {
        clock += ms
      },
      now: () => clock,
    }
    const exited = { exited: Promise.resolve(3), kill: () => undefined }
    await expect(
      waitServing({ spawned: exited, logFile: "/nowhere/machine.log", url: "http://x" }, deps),
    ).rejects.toThrow("exited with 3")
    const running = { exited: new Promise<number>(() => undefined), kill: () => undefined }
    await expect(
      waitServing({ spawned: running, logFile: "/nowhere/machine.log", url: "http://x" }, deps),
    ).rejects.toThrow("did not serve")
  })

  it("enrols the machine on the stack's test clock, so a console clock step never makes the enrolment answer look unverified", () => {
    const script = readFileSync(ENTRY, "utf8")
    const enrolStart = script.indexOf("enrolled=$(")
    const enrolEnd = script.indexOf("--token-file", enrolStart)
    expect(enrolStart).toBeGreaterThan(-1)
    expect(enrolEnd).toBeGreaterThan(enrolStart)
    const enrol = script.slice(enrolStart, enrolEnd)
    expect(script).toContain('root_state="$root_home/.local/share/ellmgate/state"')
    expect(enrol).toContain('ELLMGATE_TEST_HOME="$root_home"')
    expect(enrol).toContain("ELLMGATE_REQUIRE_TEST_CLOCK=1")
    expect(enrol).toContain('ELLMGATE_TEST_CLOCK_OFFSET_FILE="$root_state/test-clock-offset-ms"')
    const written = script.indexOf(`printf '%s' "$CLOCK_OFFSET_MS" > "$root_state/test-clock-offset-ms"`)
    expect(written).toBeGreaterThan(-1)
    expect(written).toBeLessThan(enrolStart)
    expect(script.includes(String.fromCharCode(13))).toBe(false)
  })

  it("serves from the user root under the lane home, with the clock file in its state folder", () => {
    const script = readFileSync(ENTRY, "utf8")
    const serve = script.slice(script.indexOf("exec env -i"))
    expect(script).toContain('user_state="$home/.local/share/ellmgate/state"')
    expect(serve).toContain('ELLMGATE_TEST_HOME="$home"')
    expect(serve).toContain('ELLMGATE_MANAGED_CONFIG_DIR="$home/managed"')
    expect(serve).toContain('ELLMGATE_TEST_CLOCK_OFFSET_FILE="$user_state/test-clock-offset-ms"')
  })
})
