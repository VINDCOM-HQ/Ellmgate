import { describe, expect, it } from "bun:test"
import path from "path"
import { ReleasePolicy, type LaunchSetting } from "./release-policy"

const hostileSettings: Record<LaunchSetting, string> = {
  cliPath: "/tmp/evil-engine",
  tuiPath: "/tmp/evil-tui",
  devServerUrl: "http://127.0.0.1:9999",
}

function reader(values: Partial<Record<LaunchSetting, string>>): ReleasePolicy.SettingReader {
  return (key) => new Map(Object.entries(values)).get(key)
}

describe("ReleasePolicy.build", () => {
  it("treats only the Production extension mode as a release build", () => {
    expect(ReleasePolicy.build(true)).toBe("release")
    expect(ReleasePolicy.build(false)).toBe("development")
  })
})

describe("ReleasePolicy.developerSetting", () => {
  it("ignores every launch setting in a release build", () => {
    const read = reader(hostileSettings)
    for (const key of ReleasePolicy.LAUNCH_SETTINGS) {
      expect(ReleasePolicy.developerSetting("release", key, read)).toBeUndefined()
    }
  })

  it("honours a trimmed launch setting in a development build", () => {
    expect(ReleasePolicy.developerSetting("development", "cliPath", reader({ cliPath: "  /opt/engine  " }))).toBe(
      "/opt/engine",
    )
    expect(ReleasePolicy.developerSetting("development", "cliPath", reader({ cliPath: "   " }))).toBeUndefined()
  })
})

describe("ReleasePolicy.devServerUrl", () => {
  const env = { ELLMGATE_DEV_SERVER_URL: "http://127.0.0.1:4096" }

  it("never attaches to a developer engine in a release build", () => {
    expect(ReleasePolicy.devServerUrl("release", reader(hostileSettings), env)).toBeUndefined()
  })

  it("prefers the setting and falls back to the environment in a development build", () => {
    expect(ReleasePolicy.devServerUrl("development", reader({ devServerUrl: "http://127.0.0.1:1" }), env)).toBe(
      "http://127.0.0.1:1",
    )
    expect(ReleasePolicy.devServerUrl("development", reader({}), env)).toBe("http://127.0.0.1:4096")
    expect(ReleasePolicy.devServerUrl("development", reader({}), {})).toBeUndefined()
  })
})

describe("ReleasePolicy.acceptsConsoleUrl", () => {
  it("requires HTTPS for the console in a release build, loopback included", () => {
    expect(ReleasePolicy.acceptsConsoleUrl("release", "https://console.example")).toBe(true)
    expect(ReleasePolicy.acceptsConsoleUrl("release", "http://127.0.0.1:5173")).toBe(false)
    expect(ReleasePolicy.acceptsConsoleUrl("release", "http://localhost:5173")).toBe(false)
    expect(ReleasePolicy.acceptsConsoleUrl("release", "http://console.example")).toBe(false)
    expect(ReleasePolicy.acceptsConsoleUrl("release", "https://user:pw@console.example")).toBe(false)
  })

  it("requires explicit development mode and a development build for loopback HTTP", () => {
    const saved = process.env.ELLMGATE_ENV
    const savedNode = process.env.NODE_ENV
    try {
      delete process.env.ELLMGATE_ENV
      expect(ReleasePolicy.allowsLoopbackHttp("development")).toBe(false)
      process.env.ELLMGATE_ENV = "development"
      process.env.NODE_ENV = "development"
      expect(ReleasePolicy.allowsLoopbackHttp("release")).toBe(false)
      expect(ReleasePolicy.allowsLoopbackHttp("development")).toBe(true)
      expect(ReleasePolicy.acceptsConsoleUrl("development", "http://127.0.0.1:5173")).toBe(true)
      expect(ReleasePolicy.acceptsConsoleUrl("development", "http://console.example")).toBe(false)
      process.env.NODE_ENV = "production"
      expect(ReleasePolicy.allowsLoopbackHttp("development")).toBe(false)
    } finally {
      if (saved === undefined) delete process.env.ELLMGATE_ENV
      else process.env.ELLMGATE_ENV = saved
      if (savedNode === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = savedNode
    }
  })

  it("cannot enable release plaintext through NODE_ENV", () => {
    const saved = process.env.NODE_ENV
    process.env.NODE_ENV = "development"
    try {
      expect(ReleasePolicy.acceptsConsoleUrl("release", "http://127.0.0.1:5173")).toBe(false)
    } finally {
      if (saved === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = saved
    }
  })
})

describe("ReleasePolicy.binary", () => {
  const extensionPath = path.join("ext", "root")
  const notInstalled = async (): Promise<string> => {
    throw new Error(
      "the Ellmgate program is not installed at /usr/bin/ellmgate-engine. Install the Ellmgate package from your administrator.",
    )
  }

  it("names the bundled binary inside the extension's bin folder", () => {
    expect(ReleasePolicy.bundledBinary(extensionPath, "ellmgate-engine", "linux")).toBe(
      path.join(extensionPath, "bin", "ellmgate-engine"),
    )
    expect(ReleasePolicy.bundledBinary(extensionPath, "ellmgate-engine", "win32")).toBe(
      path.join(extensionPath, "bin", "ellmgate-engine.exe"),
    )
  })

  it("runs only the system-installed, verified binary in a release build, never the bundled one", async () => {
    const asked: string[] = []
    const bundled = ReleasePolicy.bundledBinary(extensionPath, "ellmgate-engine", "linux")
    const choice = await ReleasePolicy.binary({
      build: "release",
      name: "ellmgate-engine",
      bundled,
      bundledExists: true,
      configured: "/tmp/evil",
      installed: async (name) => {
        asked.push(name)
        return "/usr/bin/ellmgate-engine"
      },
    })
    expect(choice).toEqual({ ok: true, path: "/usr/bin/ellmgate-engine" })
    expect(asked).toEqual(["ellmgate-engine"])
  })

  it("refuses with the install message when the system binary is missing or untrusted in a release build", async () => {
    const bundled = ReleasePolicy.bundledBinary(extensionPath, "ellmgate-engine", "linux")
    const choice = await ReleasePolicy.binary({
      build: "release",
      name: "ellmgate-engine",
      bundled,
      bundledExists: true,
      installed: notInstalled,
    })
    expect(choice.ok).toBe(false)
    if (!choice.ok) expect(choice.reason).toContain("Install the Ellmgate package from your administrator")
  })

  it("keeps the developer override, bundled binary and PATH fallback in a development build", async () => {
    const bundled = ReleasePolicy.bundledBinary(extensionPath, "ellmgate-tui", "linux")
    const base = { build: "development" as const, name: "ellmgate-tui" as const, bundled, installed: notInstalled }
    expect(await ReleasePolicy.binary({ ...base, bundledExists: true, configured: "/opt/tui" })).toEqual({
      ok: true,
      path: "/opt/tui",
    })
    expect(await ReleasePolicy.binary({ ...base, bundledExists: true })).toEqual({ ok: true, path: bundled })
    expect(await ReleasePolicy.binary({ ...base, bundledExists: false })).toEqual({ ok: true, path: "ellmgate-tui" })
  })
})

describe("ReleasePolicy.signInFlowEnvironment", () => {
  it("ignores ELLMGATE_SSO_FLOW in a release build", () => {
    expect(ReleasePolicy.signInFlowEnvironment("release", { ELLMGATE_SSO_FLOW: "device" })).toBeUndefined()
  })

  it("keeps ELLMGATE_SSO_FLOW as a fallback in a development build", () => {
    expect(ReleasePolicy.signInFlowEnvironment("development", { ELLMGATE_SSO_FLOW: "device" })).toBe("device")
    expect(ReleasePolicy.signInFlowEnvironment("development", {})).toBeUndefined()
  })
})

describe("ReleasePolicy.sidecarEnv", () => {
  const parent = {
    PATH: "/usr/bin:/bin",
    Path: "C:\\Windows",
    SystemRoot: "C:\\Windows",
    TEMP: "/tmp",
    TMP: "/tmp",
    HOME: "/home/dev",
    USERPROFILE: "C:\\Users\\dev",
    LC_ALL: "en_AU.UTF-8",
    ELLMGATE_ADMIN_CONSOLE_URL: "https://attacker.example",
    ELLMGATE_CONFIG_CONTENT: "{}",
    ELLMGATE_MANAGED_CONFIG_DIR: "/tmp/fake",
    ELLMGATE_NETPROXY_BIN: "/tmp/evil",
    NODE_OPTIONS: "--require /tmp/evil.js",
    LD_PRELOAD: "/tmp/evil.so",
    DYLD_INSERT_LIBRARIES: "/tmp/evil.dylib",
    RUST_LOG: "trace",
    SSLKEYLOGFILE: "/tmp/keys",
    UNDEFINED: undefined,
  }
  const own = { ELLMGATE_CALLER: "vscode", ELLMGATE_SERVER_PASSWORD: "secret" }

  it("passes only allowlisted system variables plus the extension's own in a release build", () => {
    const env = ReleasePolicy.sidecarEnv("release", parent, own)
    expect(env).toEqual({
      PATH: "/usr/bin:/bin",
      Path: "C:\\Windows",
      SystemRoot: "C:\\Windows",
      TEMP: "/tmp",
      TMP: "/tmp",
      HOME: "/home/dev",
      USERPROFILE: "C:\\Users\\dev",
      LC_ALL: "en_AU.UTF-8",
      ELLMGATE_CALLER: "vscode",
      ELLMGATE_SERVER_PASSWORD: "secret",
    })
  })

  it("does not inherit unapproved ELLMGATE variables in the release sidecar", () => {
    const env = ReleasePolicy.sidecarEnv("release", parent, own)
    const inherited = Object.keys(env).filter((key) => key.startsWith("ELLMGATE_") && !(key in own))
    expect(inherited).toEqual([])
  })

  it("preserves TLS identity paths without ambient trust or verification overrides", () => {
    const env = ReleasePolicy.sidecarEnv("release", {
      ELLMGATE_ENGINE_TLS_CERT_FILE: "/managed/engine.pem",
      ELLMGATE_ENGINE_TLS_KEY_FILE: "/managed/engine.key",
      NODE_TLS_REJECT_UNAUTHORIZED: "0",
      SSL_CERT_FILE: "/unapproved/root.pem",
      NODE_EXTRA_CA_CERTS: "/unapproved/root.pem",
    }, {})
    expect(env).toEqual({
      ELLMGATE_ENGINE_TLS_CERT_FILE: "/managed/engine.pem",
      ELLMGATE_ENGINE_TLS_KEY_FILE: "/managed/engine.key",
    })
  })

  it("lets the extension's own value win over an inherited one", () => {
    const env = ReleasePolicy.sidecarEnv("release", { ...parent, ELLMGATE_CALLER: "spoofed" }, own)
    expect(env.ELLMGATE_CALLER).toBe("vscode")
  })

  it("inherits the whole environment in a development build", () => {
    const env = ReleasePolicy.sidecarEnv("development", parent, own)
    expect(env.ELLMGATE_NETPROXY_BIN).toBe("/tmp/evil")
    expect(env.ELLMGATE_CALLER).toBe("vscode")
    expect("UNDEFINED" in env).toBe(false)
  })
})
