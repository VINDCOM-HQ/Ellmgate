import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import path from "node:path"
import { DeviceAuthorization } from "./device-authorization"

const savedTransportEnvironment = process.env.ELLMGATE_ENV
beforeEach(() => {
  process.env.ELLMGATE_ENV = "development"
})
afterEach(() => {
  if (savedTransportEnvironment === undefined) delete process.env.ELLMGATE_ENV
  else process.env.ELLMGATE_ENV = savedTransportEnvironment
})

type AuthorizationCase = { name: string; body: unknown; expected: "malformed" | Record<string, unknown> }
type PollCase = { name: string; status: number; body: string; expected: string }

const fixture = (await Bun.file(
  path.join(import.meta.dir, "../../../platform-core/test/fixtures/auth/device-authorization-cases.json"),
).json()) as { authorizations: AuthorizationCase[]; polls: PollCase[] }

const raw = (body: unknown) => (typeof body === "string" ? body : JSON.stringify(body))

function outcomeOf(run: () => unknown): unknown {
  try {
    return run()
  } catch (error) {
    if (error instanceof DeviceAuthorization.Failed) {
      return error.message === DeviceAuthorization.MESSAGES.malformed ? "malformed" : error.message
    }
    throw error
  }
}

describe("DeviceAuthorization.parse", () => {
  it("agrees with the Rust client on every shared authorization case", () => {
    expect(fixture.authorizations.length).toBeGreaterThan(15)
    for (const shared of fixture.authorizations) {
      const outcome = outcomeOf(() => DeviceAuthorization.parse(raw(shared.body)))
      expect({ name: shared.name, outcome }).toEqual({ name: shared.name, outcome: shared.expected })
    }
  })

  it("allows a loopback http verification address only when asked to", () => {
    const local = raw({
      device_code: "d",
      user_code: "ABCD",
      verification_uri: "http://127.0.0.1:9/activate",
      expires_in: 60,
    })
    expect(outcomeOf(() => DeviceAuthorization.parse(local))).toBe("malformed")
    expect(DeviceAuthorization.parse(local, true).verificationUri).toBe("http://127.0.0.1:9/activate")
  })
})

describe("DeviceAuthorization.classifyPoll", () => {
  it("agrees with the Rust client on every shared polling case", () => {
    for (const shared of fixture.polls) {
      const outcome = outcomeOf(() => DeviceAuthorization.classifyPoll(shared.status, shared.body).kind)
      expect({ name: shared.name, outcome }).toEqual({ name: shared.name, outcome: shared.expected })
    }
  })
})

class FakePacer implements DeviceAuthorization.Pacer {
  now = 1_800_000_000_000
  readonly pauses: number[] = []
  nowMs() {
    return this.now
  }
  async pause(ms: number, signal?: AbortSignal) {
    if (signal?.aborted) throw new DeviceAuthorization.Failed(DeviceAuthorization.MESSAGES.cancelled)
    this.pauses.push(ms / 1000)
    this.now += ms
  }
}

type Reply = { status: number; body: string }
const json = (status: number, body: unknown): Reply => ({ status, body: JSON.stringify(body) })
const pending = json(400, { error: "authorization_pending" })

let server: ReturnType<typeof Bun.serve> | null = null
const received: { path: string; form: URLSearchParams }[] = []

function fakeIdp(device: (base: string) => Reply, token: Reply[]): string {
  received.length = 0
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url)
      received.push({ path: url.pathname, form: new URLSearchParams(await request.text()) })
      const reply = url.pathname === "/device" ? device(url.origin) : (token.shift() ?? pending)
      return new Response(reply.body, { status: reply.status, headers: { "Content-Type": "application/json" } })
    },
  })
  return `http://127.0.0.1:${server.port}`
}

afterEach(() => {
  server?.stop(true)
  server = null
})

const authorization = (base: string, expiresIn = 900, interval = 5) =>
  json(200, {
    device_code: "dev-code-1",
    user_code: "WDJB-MJHT",
    verification_uri: `${base}/activate`,
    expires_in: expiresIn,
    interval,
  })

const granted = json(200, {
  access_token: "a",
  token_type: "Bearer",
  id_token: "i",
  refresh_token: "r",
  expires_in: 3600,
})

async function requestAndAwait(device: (base: string) => Reply, token: Reply[], pacer = new FakePacer()) {
  const base = fakeIdp(device, token)
  const found = await DeviceAuthorization.request(`${base}/device`, "agent", ["openid", "offline_access"], true)
  const expiresAtMs = pacer.nowMs() + found.expiresIn * 1000
  const grant = DeviceAuthorization.awaitGrant(`${base}/token`, "agent", found, expiresAtMs, pacer, undefined, true)
  return { found, pacer, grant }
}

describe("DeviceAuthorization request and polling", () => {
  it("requests a code for this client and scopes, then polls with the device code grant", async () => {
    const { grant } = await requestAndAwait((base) => authorization(base), [pending, granted])
    const tokens = await grant
    expect(tokens.access_token).toBe("a")
    const device = received.find((entry) => entry.path === "/device")!
    expect(device.form.get("client_id")).toBe("agent")
    expect(device.form.get("scope")).toBe("openid offline_access")
    expect(device.form.get("client_secret")).toBeNull()
    const polls = received.filter((entry) => entry.path === "/token")
    expect(polls).toHaveLength(2)
    expect(polls[0]!.form.get("grant_type")).toBe(DeviceAuthorization.DEVICE_CODE_GRANT)
    expect(polls[0]!.form.get("device_code")).toBe("dev-code-1")
    expect(polls[0]!.form.get("client_id")).toBe("agent")
  })

  it("waits the interval before every poll and adds five seconds after slow_down, up to sixty", async () => {
    const slow = json(400, { error: "slow_down" })
    const { grant, pacer } = await requestAndAwait((base) => authorization(base, 900, 50), [slow, slow, slow, granted])
    await grant
    expect(pacer.pauses).toEqual([50, 55, 60, 60])
  })

  it("ends when the provider says the code expired", async () => {
    const { grant } = await requestAndAwait((base) => authorization(base), [json(400, { error: "expired_token" })])
    await expect(grant).rejects.toThrow(DeviceAuthorization.MESSAGES.expired)
  })

  it("enforces the code lifetime even if the provider keeps saying pending", async () => {
    const { grant } = await requestAndAwait((base) => authorization(base, 12, 5), [pending, pending, pending, pending])
    await expect(grant).rejects.toThrow(DeviceAuthorization.MESSAGES.expired)
  })

  it("ends when the user declines", async () => {
    const { grant } = await requestAndAwait((base) => authorization(base), [json(400, { error: "access_denied" })])
    await expect(grant).rejects.toThrow(DeviceAuthorization.MESSAGES.denied)
  })

  it("ends on an unexpected error naming only its code", async () => {
    const { grant } = await requestAndAwait(
      (base) => authorization(base),
      [json(400, { error: "invalid_client", error_description: "secret" })],
    )
    await expect(grant).rejects.toThrow("Device sign-in failed: invalid_client")
  })

  it("stops polling when cancelled", async () => {
    const live = fakeIdp((base) => authorization(base), [])
    const found = await DeviceAuthorization.request(`${live}/device`, "agent", [], true)
    const controller = new AbortController()
    controller.abort()
    const pacer = new FakePacer()
    const grant = DeviceAuthorization.awaitGrant(
      `${live}/token`,
      "agent",
      found,
      pacer.nowMs() + 60_000,
      pacer,
      controller.signal,
      true,
    )
    await expect(grant).rejects.toThrow(DeviceAuthorization.MESSAGES.cancelled)
    expect(received.filter((entry) => entry.path === "/token")).toHaveLength(0)
  })

  it("reports a refused device authorization with a safe code", async () => {
    const live = fakeIdp(() => json(400, { error: "unauthorized_client" }), [])
    await expect(DeviceAuthorization.request(`${live}/device`, "agent", [], true)).rejects.toThrow(
      "The identity provider refused device sign-in for this app: unauthorized_client",
    )
  })

  it("never sends a device request to an insecure endpoint", async () => {
    await expect(DeviceAuthorization.request("http://idp.example/device", "agent", [])).rejects.toThrow()
    await expect(DeviceAuthorization.request("http://127.0.0.1:9/device", "agent", [], false)).rejects.toThrow()
  })
})
