import { beforeEach, afterEach, describe, expect, it } from "bun:test"
import * as net from "node:net"
import type { AgentOidc } from "@vindcom/platform-core/enterprise-contracts/agent-oidc-provider"
import {
  DEVICE_REASONS,
  INVALID_SETTING,
  parseFlowSetting,
  resolveFlowSetting,
  signIn,
  usableForwardedRedirect,
  allowsDevelopmentHttpRedirect,
  type SignInDeps,
  type SignInOidc,
} from "./sign-in-flow"
import { BrowserOpenFailed, LoopbackPortsBusy, RedirectNotForwardable } from "./oidc-loopback-node"

const CONFIG: AgentOidc.Config = {
  discoveryUrl: "https://idp.example/.well-known/openid-configuration",
  clientId: "agent",
  redirectUri: "http://127.0.0.1:19284/auth/callback",
  scopes: ["openid"],
  adminConsoleUrl: "https://console.example",
}

const TOKENS: AgentOidc.TokenSet = {
  accessToken: "access",
  refreshToken: "refresh",
  idToken: "id",
  expiresAt: Date.now() + 60_000,
}

const PROMPT: AgentOidc.DevicePrompt = {
  userCode: "WDJB-MJHT",
  verificationUri: "https://login.example/device",
  verificationUriComplete: null,
  idpHost: "login.example",
  expiresAtMs: Date.now() + 900_000,
  reason: "",
}

type Trace = { device: string[]; opened: string[]; prompts: AgentOidc.DevicePrompt[] }

function fakeOidc(trace: Trace): SignInOidc {
  return {
    generateCodeVerifier: () => "verifier",
    generateNonce: () => `n-${Math.random()}`,
    buildAuthUrl: async (config, _verifier, state) =>
      `https://idp.example/authorize?${new URLSearchParams({ redirect_uri: config.redirectUri, state })}`,
    exchangeCode: async () => TOKENS,
    verifySignIn: async () => undefined,
    deviceLogin: async (_config, options) => {
      trace.device.push(options.reason)
      options.onPrompt({ ...PROMPT, reason: options.reason })
      return { ...TOKENS, accessToken: "device-access" }
    },
  }
}

async function freePorts(count: number): Promise<number[]> {
  const servers = await Promise.all(
    Array.from(
      { length: count },
      () =>
        new Promise<net.Server>((resolve) => {
          const server = net.createServer()
          server.listen(0, "127.0.0.1", () => resolve(server))
        }),
    ),
  )
  const ports = servers.map((server) => (server.address() as net.AddressInfo).port)
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))))
  return ports
}

function completeCallback(url: string) {
  const query = new URL(url).searchParams
  setTimeout(() => {
    void fetch(`${query.get("redirect_uri")}?code=c&state=${query.get("state")}`).catch(() => undefined)
  }, 5)
}

async function run(overrides: Partial<SignInDeps> & { trace?: Trace }) {
  const trace = overrides.trace ?? { device: [], opened: [], prompts: [] }
  const [port] = await freePorts(1)
  const deps: SignInDeps = {
    setting: "auto",
    oidc: fakeOidc(trace),
    ports: [port!],
    timeoutMs: 5000,
    openBrowser: async (url) => {
      trace.opened.push(url)
      completeCallback(url)
      return true
    },
    externalRedirect: async (local) => local,
    onDevicePrompt: (prompt) => trace.prompts.push(prompt),
    ...overrides,
  }
  const outcome = await signIn({ ...CONFIG, redirectUri: `http://127.0.0.1:${port}/auth/callback` }, deps).then(
    (tokens) => ({ tokens }),
    (error: unknown) => ({ error }),
  )
  return { outcome, trace, port: port! }
}

const redirectOf = (url: string) => new URL(url).searchParams.get("redirect_uri")

describe("parseFlowSetting", () => {
  it("accepts auto, loopback and device and treats unset as auto", () => {
    expect(parseFlowSetting(undefined)).toBe("auto")
    expect(parseFlowSetting("")).toBe("auto")
    expect(parseFlowSetting("auto")).toBe("auto")
    expect(parseFlowSetting("loopback")).toBe("loopback")
    expect(parseFlowSetting("device")).toBe("device")
  })

  it("fails closed on anything else", () => {
    for (const raw of ["Device", " auto", "browser", 1, true, {}]) {
      expect(() => parseFlowSetting(raw)).toThrow(INVALID_SETTING)
    }
  })
})

describe("resolveFlowSetting", () => {
  it("prefers an explicit user or remote setting, then ELLMGATE_SSO_FLOW, then auto", () => {
    expect(resolveFlowSetting("loopback", "device")).toBe("loopback")
    expect(resolveFlowSetting("auto", "device")).toBe("auto")
    expect(resolveFlowSetting(undefined, "device")).toBe("device")
    expect(resolveFlowSetting(undefined, undefined)).toBe("auto")
    expect(resolveFlowSetting(undefined, "")).toBe("auto")
  })

  it("fails closed on an invalid value from either source", () => {
    expect(() => resolveFlowSetting("Device", undefined)).toThrow(INVALID_SETTING)
    expect(() => resolveFlowSetting(undefined, "browser")).toThrow(INVALID_SETTING)
  })
})

describe("usableForwardedRedirect", () => {
  const local = "http://127.0.0.1:19284/auth/callback"

  it("keeps a loopback address on the same port, written as 127.0.0.1", () => {
    expect(usableForwardedRedirect(local, local)).toBe(local)
    expect(usableForwardedRedirect(local, "http://localhost:19284/auth/callback")).toBe(local)
    expect(usableForwardedRedirect(local, "http://localhost:19284/auth/callback/")).toBe(null)
  })

  it("refuses a tunnel, another port or another host", () => {
    expect(usableForwardedRedirect(local, "https://example-19284.app.github.dev/auth/callback")).toBe(null)
    expect(usableForwardedRedirect(local, "http://localhost:51234/auth/callback")).toBe(null)
    expect(usableForwardedRedirect(local, "http://10.0.0.5:19284/auth/callback")).toBe(null)
    expect(usableForwardedRedirect(local, "https://127.0.0.1:19284/auth/callback")).toBe(null)
    expect(usableForwardedRedirect(local, "not a url")).toBe(null)
  })

  it("refuses an http forwarded redirect in a release build even with ELLMGATE_ENV=development", () => {
    const previous = { env: process.env.ELLMGATE_ENV, node: process.env.NODE_ENV }
    process.env.ELLMGATE_ENV = "development"
    delete process.env.NODE_ENV
    try {
      expect(usableForwardedRedirect(local, local, false)).toBe(local)
      expect(usableForwardedRedirect(local, local, true)).toBe(null)
      expect(usableForwardedRedirect(local, "http://localhost:19284/auth/callback", true)).toBe(null)
      expect(allowsDevelopmentHttpRedirect(true)).toBe(false)
    } finally {
      if (previous.env === undefined) delete process.env.ELLMGATE_ENV
      else process.env.ELLMGATE_ENV = previous.env
      if (previous.node === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = previous.node
    }
  })

  it("keeps a secure forwarded redirect in a release build", () => {
    const secure = "https://127.0.0.1:19284/auth/callback"
    expect(usableForwardedRedirect(secure, "https://localhost:19284/auth/callback", true)).toBe(secure)
  })
})

describe("signIn", () => {
  it("uses the loopback flow on a local desktop", async () => {
    const { outcome, trace, port } = await run({})
    expect(outcome).toEqual({ tokens: TOKENS })
    expect(trace.device).toHaveLength(0)
    expect(redirectOf(trace.opened[0]!)).toBe(`http://127.0.0.1:${port}/auth/callback`)
  })

  it("uses the forwarded port when a remote session forwards it to the same loopback port", async () => {
    const { outcome, trace, port } = await run({
      externalRedirect: async (local) => local.replace("127.0.0.1", "localhost"),
    })
    expect(outcome).toEqual({ tokens: TOKENS })
    expect(redirectOf(trace.opened[0]!)).toBe(`http://127.0.0.1:${port}/auth/callback`)
  })

  it("falls back to a device code when a remote session cannot forward the port", async () => {
    const { outcome, trace } = await run({
      externalRedirect: async () => "https://codespace-19284.app.github.dev/auth/callback",
    })
    expect(outcome).toEqual({ tokens: { ...TOKENS, accessToken: "device-access" } })
    expect(trace.opened).toHaveLength(0)
    expect(trace.device).toEqual([DEVICE_REASONS.remote])
    expect(trace.prompts).toHaveLength(1)
  })

  it("falls back to a device code when forwarding fails outright", async () => {
    const { trace } = await run({
      externalRedirect: async () => {
        throw new Error("no tunnel")
      },
    })
    expect(trace.device).toEqual([DEVICE_REASONS.remote])
  })

  it("falls back to a device code when every loopback port is busy", async () => {
    const [busy] = await freePorts(1)
    const holder = net.createServer()
    await new Promise<void>((resolve) => holder.listen(busy, "127.0.0.1", () => resolve()))
    try {
      const { trace } = await run({ ports: [busy!] })
      expect(trace.device).toEqual([DEVICE_REASONS.ports_busy])
    } finally {
      await new Promise((resolve) => holder.close(resolve))
    }
  })

  it("falls back to a device code when the browser cannot be opened", async () => {
    const { trace } = await run({ openBrowser: async () => false })
    expect(trace.device).toEqual([DEVICE_REASONS.browser_failed])
  })

  it("goes straight to the device code when it is requested", async () => {
    const { trace } = await run({ setting: "device" })
    expect(trace.opened).toHaveLength(0)
    expect(trace.device).toEqual([DEVICE_REASONS.requested])
  })

  it("never falls back when the loopback flow is required", async () => {
    const unforwardable = await run({
      setting: "loopback",
      externalRedirect: async () => "https://codespace-19284.app.github.dev/auth/callback",
    })
    expect("error" in unforwardable.outcome && unforwardable.outcome.error).toBeInstanceOf(RedirectNotForwardable)
    expect(unforwardable.trace.device).toHaveLength(0)

    const browserless = await run({ setting: "loopback", openBrowser: async () => false })
    expect("error" in browserless.outcome && browserless.outcome.error).toBeInstanceOf(BrowserOpenFailed)
    expect(browserless.trace.device).toHaveLength(0)

    const [busy] = await freePorts(1)
    const holder = net.createServer()
    await new Promise<void>((resolve) => holder.listen(busy, "127.0.0.1", () => resolve()))
    try {
      const crowded = await run({ setting: "loopback", ports: [busy!] })
      expect("error" in crowded.outcome && crowded.outcome.error).toBeInstanceOf(LoopbackPortsBusy)
      expect(crowded.trace.device).toHaveLength(0)
    } finally {
      await new Promise((resolve) => holder.close(resolve))
    }
  })

  it("does not fall back on other loopback failures", async () => {
    const trace: Trace = { device: [], opened: [], prompts: [] }
    const oidc = { ...fakeOidc(trace), exchangeCode: async () => Promise.reject(new Error("Token exchange failed")) }
    const { outcome } = await run({ oidc, trace })
    expect("error" in outcome && (outcome.error as Error).message).toBe("Token exchange failed")
    expect(trace.device).toHaveLength(0)
  })
})

const originalTransportMode = process.env.ELLMGATE_ENV
beforeEach(() => {
  process.env.ELLMGATE_ENV = "development"
})
afterEach(() => {
  if (originalTransportMode === undefined) delete process.env.ELLMGATE_ENV
  else process.env.ELLMGATE_ENV = originalTransportMode
})
