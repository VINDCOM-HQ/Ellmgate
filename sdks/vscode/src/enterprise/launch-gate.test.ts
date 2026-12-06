import { describe, it, expect } from "bun:test"
import { appendPromptRequest, needsPasswordFile, resolveLaunchDecision, resolveTerminalLaunch } from "./launch-gate"
import { licenseBlockedText } from "./license-blocked-text"
import { ENGINE_PASSWORD_ENV } from "@ellmgate-ai/sdk/engine-launch"

const NOT_CONFIGURED = "Ellmgate is not configured."

function decision(over: Partial<Parameters<typeof resolveLaunchDecision>[0]>) {
  return resolveLaunchDecision({
    enterprise: true,
    licenseBlockedReason: null,
    notConfiguredMessage: NOT_CONFIGURED,
    ...over,
  })
}

describe("resolveLaunchDecision (gate parity with the TUI LicenseChecker)", () => {
  it("allows a launch once a deployment is resolved and the licence is not blocked", () => {
    expect(decision({ enterprise: true, licenseBlockedReason: null }).blocked).toBe(false)
  })

  it("blocks when the licence is blocked, showing the client's own text for the code", () => {
    expect(decision({ enterprise: true, licenseBlockedReason: "license_expired" })).toEqual({
      blocked: true,
      reason: licenseBlockedText("license_expired"),
    })
  })

  it("blocks when no deployment is resolved (no enterprise config and no community admin console)", () => {
    expect(decision({ enterprise: false })).toEqual({
      blocked: true,
      reason: NOT_CONFIGURED,
    })
  })
})

const WORKSPACE = "/home/dev/project"
const SOCKET = "/run/user/1000/ellmgate-abc123/engine.sock"
const PASSWORD = "f".repeat(64)
const PASSWORD_FILE = "C:\\Users\\dev\\AppData\\Local\\Ellmgate\\terminal-handoff\\0123\\attach-password"
const TUI = "C:\\Program Files\\Ellmgate\\ellmgate-tui.exe"

function tcpLaunch(over: Partial<Parameters<typeof resolveTerminalLaunch>[0]> = {}) {
  return resolveTerminalLaunch({
    connection: {
      baseUrl: "http://127.0.0.1:53111",
      basicAuth: { username: "ellmgate", password: PASSWORD },
    },
    tuiPath: TUI,
    directory: WORKSPACE,
    adminConsoleUrl: "https://ac.example",
    passwordFile: PASSWORD_FILE,
    ...over,
  })
}

function unixLaunch(over: Partial<Parameters<typeof resolveTerminalLaunch>[0]> = {}) {
  return resolveTerminalLaunch({
    connection: { baseUrl: "http://localhost", socketPath: SOCKET },
    tuiPath: "/usr/bin/ellmgate-tui",
    directory: WORKSPACE,
    adminConsoleUrl: "https://ac.example",
    ...over,
  })
}

describe("resolveTerminalLaunch (terminal is the Rust TUI attached to the panel engine)", () => {
  it("runs the TUI binary directly and hands a TCP engine password over through --password-file", () => {
    const launch = tcpLaunch()
    expect(launch.shellPath).toBe(TUI)
    expect(launch.shellArgs).toEqual([
      "attach",
      "http://127.0.0.1:53111",
      "--dir",
      WORKSPACE,
      "--password-file",
      PASSWORD_FILE,
    ])
  })

  it("never puts the engine password on the command line or in the environment", () => {
    const launch = tcpLaunch()
    expect(launch.shellArgs.some((arg) => arg.includes(PASSWORD))).toBe(false)
    expect(launch.shellArgs).not.toContain("--password")
    expect(launch.shellArgs).not.toContain("-p")
    expect(Object.values(launch.env).some((value) => value.includes(PASSWORD))).toBe(false)
    expect(ENGINE_PASSWORD_ENV in launch.env).toBe(false)
    expect("ELLMGATE_API_USER" in launch.env).toBe(false)
  })

  it("refuses a TCP engine password without a hand-off file", () => {
    expect(() => tcpLaunch({ passwordFile: undefined })).toThrow(/password file/)
    expect(() => tcpLaunch({ passwordFile: "attach-password" })).toThrow(/absolute/)
  })

  it("reports which connections need a password file", () => {
    expect(
      needsPasswordFile({ baseUrl: "http://127.0.0.1:1", basicAuth: { username: "ellmgate", password: "x" } }),
    ).toBe("x")
    expect(needsPasswordFile({ baseUrl: "http://localhost", socketPath: SOCKET })).toBeUndefined()
    expect(needsPasswordFile({ baseUrl: "http://127.0.0.1:4096" })).toBeUndefined()
  })

  it("attaches over the panel engine's unix socket without any password", () => {
    const launch = unixLaunch()
    expect(launch.shellPath).toBe("/usr/bin/ellmgate-tui")
    expect(launch.shellArgs).toEqual(["attach", `unix:${SOCKET}`, "--dir", WORKSPACE])
    expect(ENGINE_PASSWORD_ENV in launch.env).toBe(false)
    expect("ELLMGATE_API_USER" in launch.env).toBe(false)
  })

  it("rejects a relative socket path", () => {
    expect(() => unixLaunch({ connection: { baseUrl: "http://localhost", socketPath: "engine.sock" } })).toThrow()
  })

  it("marks the caller and passes the admin console URL", () => {
    for (const launch of [tcpLaunch(), unixLaunch()]) {
      expect(launch.env.ELLMGATE_CALLER).toBe("vscode")
      expect(launch.env.ELLMGATE_ADMIN_CONSOLE_URL).toBe("https://ac.example")
    }
  })

  it("omits the admin console URL when no deployment is resolved", () => {
    expect("ELLMGATE_ADMIN_CONSOLE_URL" in tcpLaunch({ adminConsoleUrl: undefined }).env).toBe(false)
  })

  it("attaches to a password-less dev server without inventing credentials", () => {
    const launch = tcpLaunch({ connection: { baseUrl: "http://127.0.0.1:4096" }, passwordFile: undefined })
    expect(launch.shellArgs).toEqual(["attach", "http://127.0.0.1:4096", "--dir", WORKSPACE])
    expect(ENGINE_PASSWORD_ENV in launch.env).toBe(false)
  })

  it("passes only the console URL and the caller, never a token", () => {
    expect(Object.keys(tcpLaunch().env).sort()).toEqual(["ELLMGATE_ADMIN_CONSOLE_URL", "ELLMGATE_CALLER"])
    expect(Object.keys(unixLaunch().env).sort()).toEqual(["ELLMGATE_ADMIN_CONSOLE_URL", "ELLMGATE_CALLER"])
  })
})

describe("appendPromptRequest (Insert At-Mention through the panel engine)", () => {
  it("sends an append_prompt client command for the terminal client of the workspace", () => {
    const request = appendPromptRequest(
      { baseUrl: "http://127.0.0.1:53111", authHeader: "Basic abc", directory: WORKSPACE },
      "@src/index.ts#L3",
    )
    expect(request.url).toBe("http://127.0.0.1:53111/api/v1/client-commands")
    expect(request.init.method).toBe("POST")
    expect(request.init.headers["x-ellmgate-workspace"]).toBe(encodeURIComponent(WORKSPACE))
    expect(request.init.headers["x-ellmgate-client"]).toMatch(/^vscode\//)
    expect(request.init.headers["Content-Type"]).toBe("application/json")
    expect(request.init.headers.Authorization).toBe("Basic abc")
    expect(JSON.parse(request.init.body)).toEqual({
      target: "terminal_client",
      command: { kind: "append_prompt", text: "@src/index.ts#L3" },
    })
  })

  it("sends no Authorization header over a socket connection", () => {
    const request = appendPromptRequest(
      { baseUrl: "http://localhost", authHeader: undefined, directory: WORKSPACE },
      "@a.ts",
    )
    expect("Authorization" in request.init.headers).toBe(false)
    expect(request.init.headers["x-ellmgate-workspace"]).toBe(encodeURIComponent(WORKSPACE))
  })
})
