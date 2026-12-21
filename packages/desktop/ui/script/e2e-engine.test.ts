import { describe, expect, it } from "bun:test"
import path from "node:path"
import {
  engineEnvironment,
  engineExecutableFromCargoMessages,
  insecureStorageProbeArgs,
  reportsIsolatedTestEngine,
  sandboxLayout,
  seedModel,
} from "./e2e-engine"

const sandbox = path.join(path.sep === "\\" ? "C:\tmp" : "/tmp", "ellmgate-e2e-abc")

describe("sandboxLayout", () => {
  it("places every engine directory inside the sandbox", () => {
    const layout = sandboxLayout(sandbox)
    for (const dir of Object.values(layout)) {
      expect(dir.startsWith(sandbox + path.sep)).toBe(true)
    }
  })
})

describe("engineEnvironment", () => {
  const base = {
    HOME: "/home/real",
    USERPROFILE: "C:\Users\real",
    LOCALAPPDATA: "C:\Users\real\AppData\Local",
    APPDATA: "C:\Users\real\AppData\Roaming",
    XDG_DATA_HOME: "/home/real/.local/share",
    ELLMGATE_SERVER_PASSWORD: "leaked",
    ELLMGATE_SERVER_USERNAME: "leaked",
    ELLMGATE_ENGINE_BACKEND: "ellmgate",
    ELLMGATE_CONFIG_CONTENT: "{}",
    ELLMGATE_CONFIG_SIGNING_KEY: "secret",
    ELLMGATE_ALLOW_NONLOOPBACK: "1",
    PATH: "/usr/bin",
  }
  const env = engineEnvironment(sandbox, "/repo", base)

  it("redirects every home and data location into the sandbox", () => {
    const layout = sandboxLayout(sandbox)
    expect(env.ELLMGATE_TEST_HOME).toBe(layout.home)
    expect(env.HOME).toBe(layout.home)
    expect(env.USERPROFILE).toBe(layout.home)
    expect(env.LOCALAPPDATA).toBe(layout.localAppData)
    expect(env.APPDATA).toBe(layout.roamingAppData)
    expect(env.XDG_DATA_HOME).toBe(layout.share)
    expect(env.XDG_CACHE_HOME).toBe(layout.cache)
    expect(env.XDG_CONFIG_HOME).toBe(layout.config)
    expect(env.XDG_STATE_HOME).toBe(layout.state)
    expect(env.ELLMGATE_MANAGED_CONFIG_DIR).toBe(layout.managed)
  })

  it("keeps storage keys in sandbox files instead of the real OS keystore", () => {
    expect(env.ELLMGATE_INSECURE_TEST_STORAGE_KEY_DIR).toBe(sandboxLayout(sandbox).keys)
  })

  it("runs the engine as an isolated community loopback instance", () => {
    expect(env.ELLMGATE_ENTERPRISE).toBe("false")
    expect(env.ELLMGATE_ENV).toBe("development")
    expect(env.ELLMGATE_DIRECTORY).toBe("/repo")
    expect(env.PATH).toBe("/usr/bin")
  })

  it("confines process-scoped engine stores to a private temporary directory", () => {
    const isolated = engineEnvironment(sandbox, "/repo", {
      Temp: "/inherited",
      TMP: "/inherited",
      TMPDIR: "/inherited",
    })
    expect(isolated.Temp).toBeUndefined()
    for (const key of ["TEMP", "TMP", "TMPDIR"]) {
      expect(isolated[key]).toBe(path.join(sandbox, "temp"))
    }
  })

  it("passes through only the allowlisted process variables", () => {
    const leaky = {
      Path: "/windows",
      SystemRoot: "/windows",
      ELLMGATE_ADMIN_CONSOLE_URL: "https://admin.example.com",
      ELLMGATE_CONFIG: "/real/ellmgate.json",
      ELLMGATE_CONFIG_DIR: "/real",
      ELLMGATE_PERMISSION: "{}",
      ELLMGATE_MANAGED_DIR_NAME: "real",
      ELLMGATE_SANDBOX_BIN: "/real/sandbox",
      ELLMGATE_NETPROXY_BIN: "/real/netproxy",
      ELLMGATE_REQUIRE_HTTPS: "1",
      ELLMGATE_LOCAL_SESSION_RETENTION_DAYS: "1",
      GATEWAY_URL: "https://gw",
      GATEWAY_TOKEN: "tok",
      ADMIN_CONSOLE_URL: "https://admin",
      OPENAI_API_KEY: "sk-real",
      AWS_SECRET_ACCESS_KEY: "aws",
      SOMETHING_ELSE: "x",
    }
    const isolated = engineEnvironment(sandbox, "/repo", leaky)
    expect(isolated.Path).toBe("/windows")
    expect(isolated.SystemRoot).toBe("/windows")
    for (const key of Object.keys(leaky).filter((key) => !["Path", "SystemRoot"].includes(key))) {
      expect(isolated[key]).toBeUndefined()
    }
  })

  it("drops every inherited credential, backend and override", () => {
    for (const key of [
      "ELLMGATE_SERVER_PASSWORD",
      "ELLMGATE_SERVER_USERNAME",
      "ELLMGATE_ENGINE_BACKEND",
      "ELLMGATE_CONFIG_CONTENT",
      "ELLMGATE_CONFIG_SIGNING_KEY",
      "ELLMGATE_ALLOW_NONLOOPBACK",
      "XDG_DATA_HOME_UNUSED",
    ]) {
      expect(env[key]).toBeUndefined()
    }
    expect(
      Object.keys(env)
        .filter((key) => key.startsWith("ELLMGATE_"))
        .sort(),
    ).toEqual(
      [
        "ELLMGATE_DIRECTORY",
        "ELLMGATE_ENTERPRISE",
        "ELLMGATE_ENV",
        "ELLMGATE_INSECURE_TEST_STORAGE_KEY_DIR",
        "ELLMGATE_MANAGED_CONFIG_DIR",
        "ELLMGATE_REQUIRE_INSECURE_TEST_STORAGE",
        "ELLMGATE_TEST_HOME",
      ].sort(),
    )
  })

  it("asks the engine to refuse to start without insecure test storage", () => {
    expect(env.ELLMGATE_REQUIRE_INSECURE_TEST_STORAGE).toBe("1")
  })

  it("does not mutate the inherited environment", () => {
    expect(base.HOME).toBe("/home/real")
    expect(base.ELLMGATE_SERVER_PASSWORD).toBe("leaked")
  })
})

describe("engineExecutableFromCargoMessages", () => {
  const artifact = (name: string, kind: string, executable: string | null) =>
    JSON.stringify({ reason: "compiler-artifact", target: { name, kind: [kind] }, executable })

  it("returns the ellmgate-engine binary path from cargo's JSON messages", () => {
    const output = [
      JSON.stringify({ reason: "build-script-executed" }),
      artifact("ellmgate_engine", "lib", null),
      artifact("ellmgate-engine", "bin", "/target/debug/ellmgate-engine"),
      JSON.stringify({ reason: "build-finished", success: true }),
    ].join("\n")
    expect(engineExecutableFromCargoMessages(output)).toBe("/target/debug/ellmgate-engine")
  })

  it("ignores non-JSON lines", () => {
    const output = ["   Compiling ellmgate-engine", artifact("ellmgate-engine", "bin", "/t/ellmgate-engine")].join("\n")
    expect(engineExecutableFromCargoMessages(output)).toBe("/t/ellmgate-engine")
  })

  it("throws when cargo produced no engine binary", () => {
    expect(() => engineExecutableFromCargoMessages(artifact("other", "bin", "/t/other"))).toThrow(
      /did not produce the ellmgate-engine binary/,
    )
  })
})

describe("seedModel", () => {
  it("splits provider and model ids", () => {
    expect(seedModel("openai/gpt-5-nano")).toEqual({ providerId: "openai", modelId: "gpt-5-nano" })
  })

  it("keeps slashes that belong to the model id", () => {
    expect(seedModel("openrouter/anthropic/claude")).toEqual({ providerId: "openrouter", modelId: "anthropic/claude" })
  })

  it("rejects values without a provider and model", () => {
    expect(() => seedModel("gpt-5-nano")).toThrow(/provider\/model/)
  })
})

describe("isolated test engine probe", () => {
  it("binds a documentation-range address so the engine exits before opening storage", () => {
    expect(insecureStorageProbeArgs()).toEqual(["serve", "--hostname", "192.0.2.1", "--port", "0"])
  })

  it("rejects prebuilt engines without both temporary storage and machine isolation", () => {
    expect(reportsIsolatedTestEngine("WARN insecure test storage is active: local storage keys are plain files")).toBe(
      false,
    )
    expect(reportsIsolatedTestEngine("WARN isolated test machine is active")).toBe(false)
    expect(reportsIsolatedTestEngine("refusing to bind non-loopback address")).toBe(false)
  })

  it("recognises both warnings, with or without ANSI colour codes", () => {
    expect(reportsIsolatedTestEngine("WARN insecure test storage is active\nWARN isolated test machine is active")).toBe(
      true,
    )
    expect(
      reportsIsolatedTestEngine(
        "\u001b[33m WARN\u001b[0m \u001b[2mellmgate_engine\u001b[0m: insecure test storage is active: keys\nWARN isolated test machine is active",
      ),
    ).toBe(true)
  })
})
