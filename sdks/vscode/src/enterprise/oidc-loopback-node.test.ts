import { describe, expect, it } from "bun:test"
import * as net from "node:net"
import {
  authenticateLoopback,
  BrowserOpenFailed,
  candidatePorts,
  LoopbackPortsBusy,
  type LoopbackOidc,
} from "./oidc-loopback-node"
import type { AgentOidc } from "@vindcom/platform-core/enterprise-contracts/agent-oidc-provider"

type Recorded = { verified: { nonce?: string; startedAtSecs: number; redirectUri: string }[]; exchanged: string[] }

const CONFIG: AgentOidc.Config = {
  discoveryUrl: "https://idp.example/.well-known/openid-configuration",
  clientId: "agent",
  redirectUri: "http://127.0.0.1:19284/auth/callback",
  scopes: ["openid"],
  adminConsoleUrl: "https://console.example",
}

function fakeOidc(recorded: Recorded, refusal?: Error): LoopbackOidc {
  return {
    generateCodeVerifier: () => "verifier",
    generateNonce: (() => {
      let count = 0
      return () => `random-${++count}`
    })(),
    buildAuthUrl: async (config, _verifier, state, nonce) =>
      `https://idp.example/authorize?${new URLSearchParams({ redirect_uri: config.redirectUri, state, nonce: nonce ?? "" })}`,
    exchangeCode: async (config, code) => {
      recorded.exchanged.push(`${code}@${config.redirectUri}`)
      return { accessToken: "access", refreshToken: "refresh", idToken: "id", expiresAt: Date.now() + 60_000 }
    },
    verifySignIn: async (config, _tokens, check) => {
      recorded.verified.push({ ...check, redirectUri: config.redirectUri })
      if (refusal) throw refusal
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

function completingBrowser(opened: string[]) {
  return async (url: string) => {
    opened.push(url)
    const query = new URL(url).searchParams
    const redirect = query.get("redirect_uri") ?? ""
    setTimeout(() => {
      void fetch(`${redirect}?code=code-1&state=${query.get("state")}`).catch(() => undefined)
    }, 5)
  }
}

describe("authenticateLoopback", () => {
  it("checks the exchanged tokens against the nonce it sent and the sign-in start", async () => {
    const recorded: Recorded = { verified: [], exchanged: [] }
    const opened: string[] = []
    const [port] = await freePorts(1)
    const before = Math.floor(Date.now() / 1000)
    const tokens = await authenticateLoopback(
      fakeOidc(recorded),
      { ...CONFIG, redirectUri: `http://127.0.0.1:${port}/auth/callback` },
      { openBrowser: completingBrowser(opened), timeoutMs: 5000 },
    )
    expect(tokens.accessToken).toBe("access")
    const sentNonce = new URL(opened[0]!).searchParams.get("nonce")
    expect(recorded.verified).toHaveLength(1)
    expect(recorded.verified[0]!.nonce).toBe(sentNonce!)
    expect(recorded.verified[0]!.startedAtSecs).toBeGreaterThanOrEqual(before)
    expect(recorded.verified[0]!.redirectUri).toBe(`http://127.0.0.1:${port}/auth/callback`)
  })

  it("fails the sign-in when the token is refused", async () => {
    const recorded: Recorded = { verified: [], exchanged: [] }
    const [port] = await freePorts(1)
    const refused = new Error("The identity provider issued a token that is not valid for this app")
    const attempt = authenticateLoopback(
      fakeOidc(recorded, refused),
      { ...CONFIG, redirectUri: `http://127.0.0.1:${port}/auth/callback` },
      { openBrowser: completingBrowser([]), timeoutMs: 5000 },
    )
    await expect(attempt).rejects.toThrow("not valid for this app")
    expect(recorded.exchanged).toHaveLength(1)
  })
})

describe("candidatePorts", () => {
  it("tries the configured port first, then the rest of 19284-19286", () => {
    expect(candidatePorts(19284)).toEqual([19284, 19285, 19286])
    expect(candidatePorts(19285)).toEqual([19285, 19284, 19286])
    expect(candidatePorts(19286)).toEqual([19286, 19284, 19285])
    expect(candidatePorts(8123)).toEqual([8123])
  })
})

describe("authenticateLoopback redirect", () => {
  it("sends a localhost configuration to the identity provider as 127.0.0.1", async () => {
    const opened: string[] = []
    const [port] = await freePorts(1)
    await authenticateLoopback(
      fakeOidc({ verified: [], exchanged: [] }),
      { ...CONFIG, redirectUri: `http://localhost:${port}/auth/callback` },
      { openBrowser: completingBrowser(opened), timeoutMs: 5000 },
    )
    expect(new URL(opened[0]!).searchParams.get("redirect_uri")).toBe(`http://127.0.0.1:${port}/auth/callback`)
  })

  it("moves to the next candidate port when the first is busy", async () => {
    const [busy, spare] = await freePorts(2)
    const holder = net.createServer()
    await new Promise<void>((resolve) => holder.listen(busy, "127.0.0.1", () => resolve()))
    const opened: string[] = []
    try {
      await authenticateLoopback(
        fakeOidc({ verified: [], exchanged: [] }),
        { ...CONFIG, redirectUri: `http://127.0.0.1:${busy}/auth/callback` },
        { openBrowser: completingBrowser(opened), timeoutMs: 5000, ports: [busy!, spare!] },
      )
    } finally {
      await new Promise((resolve) => holder.close(resolve))
    }
    expect(new URL(opened[0]!).searchParams.get("redirect_uri")).toBe(`http://127.0.0.1:${spare}/auth/callback`)
  })

  it("reports busy ports when every candidate is taken", async () => {
    const ports = await freePorts(2)
    const holders = await Promise.all(
      ports.map(
        (port) =>
          new Promise<net.Server>((resolve) => {
            const holder = net.createServer()
            holder.listen(port, "127.0.0.1", () => resolve(holder))
          }),
      ),
    )
    try {
      const attempt = authenticateLoopback(
        fakeOidc({ verified: [], exchanged: [] }),
        { ...CONFIG, redirectUri: `http://127.0.0.1:${ports[0]}/auth/callback` },
        { openBrowser: completingBrowser([]), timeoutMs: 5000, ports },
      )
      await expect(attempt).rejects.toBeInstanceOf(LoopbackPortsBusy)
    } finally {
      await Promise.all(holders.map((holder) => new Promise((resolve) => holder.close(resolve))))
    }
  })
})

describe("authenticateLoopback cleanup", () => {
  it("leaves no pending timer or unhandled rejection when the attempt is abandoned", async () => {
    const unhandled: unknown[] = []
    const record = (reason: unknown) => unhandled.push(reason)
    process.on("unhandledRejection", record)
    try {
      const [port] = await freePorts(1)
      const attempt = authenticateLoopback(
        fakeOidc({ verified: [], exchanged: [] }),
        { ...CONFIG, redirectUri: `http://127.0.0.1:${port}/auth/callback` },
        { openBrowser: async () => false, timeoutMs: 40 },
      )
      await expect(attempt).rejects.toBeInstanceOf(BrowserOpenFailed)
      await new Promise((resolve) => setTimeout(resolve, 120))
      expect(unhandled).toEqual([])
    } finally {
      process.off("unhandledRejection", record)
    }
  })
})
