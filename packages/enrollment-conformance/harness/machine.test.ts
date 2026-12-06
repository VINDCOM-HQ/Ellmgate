import { describe, expect, it } from "bun:test"
import { join } from "node:path"
import { Machine } from "./machine"

const identity = {
  deploymentId: "11111111-1111-4111-8111-111111111111",
  consoleUrl: "http://127.0.0.1:5173",
  signingKey: { kid: "k1_AAAAAAAAAAAAAAAA", publicKey: "B".repeat(43) },
  pinnedKey: `k1_AAAAAAAAAAAAAAAA:${"B".repeat(43)}`,
  deploymentFingerprint: "0".repeat(32),
}

describe("Machine.assertEphemeral", () => {
  it("refuses to touch machine scope unless CI marks the runner as ephemeral", () => {
    expect(() => Machine.assertEphemeral({})).toThrow(/ephemeral/)
    expect(() => Machine.assertEphemeral({ CI: "true" })).toThrow(/ephemeral/)
    expect(() => Machine.assertEphemeral({ CONFORMANCE_EPHEMERAL_RUNNER: "1" })).toThrow(/ephemeral/)
    expect(() => Machine.assertEphemeral({ CI: "true", CONFORMANCE_EPHEMERAL_RUNNER: "1" })).not.toThrow()
  })
})

describe("Machine.policyDocument", () => {
  it("names the console, the expected deployment and the pinned signing key only", () => {
    expect(Machine.policyDocument(identity, "http://127.0.0.1:5173/")).toEqual({
      consoleUrl: "http://127.0.0.1:5173/",
      expectedDeploymentId: identity.deploymentId,
      pinnedKeys: [identity.signingKey],
    })
  })
})

describe("Machine.enrolCommand", () => {
  const env = { HOME: "/w/machine/home", ELLMGATE_REQUIRE_INSECURE_TEST_STORAGE: "1" }

  it("runs the engine as root through sudo with an explicit environment on Linux", () => {
    expect(
      Machine.enrolCommand({
        mode: "sudo",
        binary: "/w/bin/ellmgate-engine",
        tokenFile: "/w/token",
        requireMak: false,
        env,
      }),
    ).toEqual([
      "sudo",
      "-n",
      "env",
      "-i",
      "HOME=/w/machine/home",
      "ELLMGATE_REQUIRE_INSECURE_TEST_STORAGE=1",
      "/w/bin/ellmgate-engine",
      "enroll",
      "--machine",
      "--token-file",
      "/w/token",
      "--json",
    ])
  })

  it("runs the engine directly from the elevated Windows runner and asks for the MAK", () => {
    expect(
      Machine.enrolCommand({
        mode: "elevated",
        binary: "C:\\w\\ellmgate-engine.exe",
        tokenFile: "C:\\w\\token",
        requireMak: true,
        env,
      }),
    ).toEqual([
      "C:\\w\\ellmgate-engine.exe",
      "enroll",
      "--machine",
      "--token-file",
      "C:\\w\\token",
      "--json",
      "--require-mak",
    ])
  })

  it("refuses an environment value with a line break", () => {
    expect(() =>
      Machine.enrolCommand({ mode: "sudo", binary: "/b", tokenFile: "/t", requireMak: false, env: { BAD: "a\nb" } }),
    ).toThrow()
  })
})

describe("Machine.windowsPolicyScript", () => {
  it("takes every value from the environment and never interpolates it", () => {
    const script = Machine.windowsPolicyScript()
    expect(script).toContain("$env:CONFORMANCE_POLICY_CONSOLE_URL")
    expect(script).toContain("$env:CONFORMANCE_POLICY_DEPLOYMENT_ID")
    expect(script).toContain("$env:CONFORMANCE_POLICY_PINNED_KEYS")
    expect(script).toContain("SetAccessRuleProtection($true, $false)")
    expect(script).not.toContain(identity.deploymentId)
  })
})

describe("Machine.parseCliJson", () => {
  it("reads the last JSON object the CLI printed", () => {
    expect(Machine.parseCliJson('warning line\n{"state":"enrolled","attestation":"software"}\n')).toEqual({
      state: "enrolled",
      attestation: "software",
    })
  })

  it("answers null when nothing parses", () => {
    expect(Machine.parseCliJson("no json here")).toBeNull()
  })
})

describe("Machine.expectedAttestation", () => {
  it("expects a MAK on Windows (software KSP on hosted runners without a TPM) and none on Linux", () => {
    expect(Machine.expectedAttestation("win32")).toEqual(["software", "tpm"])
    expect(Machine.expectedAttestation("linux")).toEqual(["none"])
  })

  it("expects machine-attested user keys only where a MAK exists", () => {
    expect(Machine.expectedBinding("win32")).toBe("machine_attested")
    expect(Machine.expectedBinding("linux")).toBe("asserted")
  })
})

describe("Machine.cliEnvironment", () => {
  it("keeps the root engine profile out of the runner's home and uses test storage", () => {
    expect(Machine.cliRoot("sudo", "/w")).toBe("/var/lib/ellmgate-conformance")
    const env = Machine.cliEnvironment("/var/lib/ellmgate-conformance", "linux")
    expect(env.HOME).toBe(join("/var/lib/ellmgate-conformance", "home"))
    expect(env.ELLMGATE_REQUIRE_INSECURE_TEST_STORAGE).toBe("1")
    expect(env.ELLMGATE_INSECURE_TEST_STORAGE_KEY_DIR).toBe(join("/var/lib/ellmgate-conformance", "keys"))
    expect(env.ELLMGATE_TEST_HOME).toBe(join("/var/lib/ellmgate-conformance", "home"))
  })

  it("keeps the elevated Windows profile inside the work directory", () => {
    expect(Machine.cliRoot("elevated", "C:\\w")).toBe(join("C:\\w", "machine-profile"))
    expect(Machine.cliEnvironment(join("C:\\w", "machine-profile"), "win32").LOCALAPPDATA).toBe(
      join("C:\\w", "machine-profile", "localappdata"),
    )
    expect(Machine.cliEnvironment(join("C:\\w", "machine-profile"), "win32").ELLMGATE_TEST_HOME).toBe(
      join("C:\\w", "machine-profile", "home"),
    )
  })
})
