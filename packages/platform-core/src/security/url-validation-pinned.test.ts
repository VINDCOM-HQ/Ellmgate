import { afterEach, describe, expect, it } from "bun:test"
import { UrlValidation } from "./url-validation"

function mockFetch(handler: (input: Parameters<typeof fetch>[0]) => Promise<Response>): typeof fetch {
  return Object.assign(handler, { preconnect: globalThis.fetch.preconnect })
}

interface TransportCall {
  readonly url: string
  readonly init: Omit<RequestInit, "redirect">
  readonly connection?: UrlValidation.PinnedConnection
  readonly tls: UrlValidation.PinnedTransportTlsOptions
}

interface TransportStub {
  readonly transport: UrlValidation.PinnedTransport
  readonly calls: readonly TransportCall[]
}

function makeTransport(handler: (call: TransportCall, index: number) => Response): TransportStub {
  const calls: TransportCall[] = []
  const transport: UrlValidation.PinnedTransport = async (request) => {
    const call: TransportCall = {
      url: request.url,
      init: request.init,
      ...(request.connection === undefined ? {} : { connection: request.connection }),
      tls: request.tls,
    }
    calls.push(call)
    return handler(call, calls.length)
  }
  return { transport, calls }
}

function okTransport(): TransportStub {
  return makeTransport(() => new Response(JSON.stringify({ ok: true }), { status: 200 }))
}

interface ResolverStub {
  readonly resolve: UrlValidation.AddressResolver
  readonly calls: readonly string[]
}

function makeResolver(
  first: Readonly<Record<string, readonly string[]>>,
  rebind?: Readonly<Record<string, readonly string[]>>,
): ResolverStub {
  const calls: string[] = []
  const resolve: UrlValidation.AddressResolver = async (hostname: string): Promise<readonly string[]> => {
    const seenBefore = calls.includes(hostname)
    calls.push(hostname)
    const table = seenBefore && rebind ? rebind : first
    return table[hostname] ?? first[hostname] ?? []
  }
  return { resolve, calls }
}

const BLOCKED_ADDRESSES: readonly string[] = [
  "127.0.0.1",
  "::1",
  "10.0.0.5",
  "10.1.1.9",
  "169.254.169.254",
  "fd00::1",
  "0.0.0.0",
]

interface SsrfRow {
  readonly label: string
  readonly url: string
  readonly resolves: Readonly<Record<string, readonly string[]>>
  readonly rebind?: Readonly<Record<string, readonly string[]>>
  readonly redirectTo?: string
  readonly blocked: boolean
  readonly pinnedAddress?: string
}

const SSRF_TABLE: readonly SsrfRow[] = [
  {
    label: "loopback IPv4 (127.0.0.1)",
    url: "https://mcp.attacker.test/rpc",
    resolves: { "mcp.attacker.test": ["127.0.0.1"] },
    blocked: true,
  },
  {
    label: "loopback IPv6 (::1)",
    url: "https://mcp.attacker.test/rpc",
    resolves: { "mcp.attacker.test": ["::1"] },
    blocked: true,
  },
  {
    label: "hostname that resolves to loopback (127.0.0.1)",
    url: "https://loopback.attacker.test/rpc",
    resolves: { "loopback.attacker.test": ["127.0.0.1"] },
    blocked: true,
  },
  {
    label: "hostname that resolves to RFC1918 (10.0.0.1)",
    url: "https://ten.attacker.test/rpc",
    resolves: { "ten.attacker.test": ["10.0.0.1"] },
    blocked: true,
  },
  {
    label: "hostname with one public and one private answer",
    url: "https://mixed.attacker.test/rpc",
    resolves: { "mixed.attacker.test": ["93.184.216.34", "169.254.169.254"] },
    blocked: true,
  },
  {
    label: "RFC1918 private range (10.0.0.5)",
    url: "https://mcp.attacker.test/rpc",
    resolves: { "mcp.attacker.test": ["10.0.0.5"] },
    blocked: true,
  },
  {
    label: "link-local cloud metadata (169.254.169.254)",
    url: "https://mcp.attacker.test/rpc",
    resolves: { "mcp.attacker.test": ["169.254.169.254"] },
    blocked: true,
  },
  {
    label: "IPv6 unique-local (fd00::1)",
    url: "https://mcp.attacker.test/rpc",
    resolves: { "mcp.attacker.test": ["fd00::1"] },
    blocked: true,
  },
  {
    label: "unspecified address (0.0.0.0)",
    url: "https://mcp.attacker.test/rpc",
    resolves: { "mcp.attacker.test": ["0.0.0.0"] },
    blocked: true,
  },
  {
    label: "redirect from a public host to a private target",
    url: "https://public.example.test/rpc",
    resolves: { "public.example.test": ["93.184.216.34"], "internal.example.test": ["10.1.1.9"] },
    redirectTo: "https://internal.example.test/rpc",
    blocked: true,
  },
  {
    label: "DNS rebinding: public on the first lookup, loopback on the second",
    url: "https://rebind.attacker.test/rpc",
    resolves: { "rebind.attacker.test": ["93.184.216.34"] },
    rebind: { "rebind.attacker.test": ["127.0.0.1"] },
    blocked: false,
    pinnedAddress: "93.184.216.34",
  },
]

describe("UrlValidation.safeFetchPinned operator allowlist (ENTERPRISE_SSRF_ALLOWLIST_HOSTS)", () => {
  const KEY = "ENTERPRISE_SSRF_ALLOWLIST_HOSTS"
  const original = process.env[KEY]

  afterEach(() => {
    if (original === undefined) {
      delete process.env[KEY]
    } else {
      process.env[KEY] = original
    }
  })

  it("blocks an on-prem identity provider on a private address by default", async () => {
    delete process.env[KEY]
    const stub = makeTransport(() => new Response("{}", { status: 200 }))
    const resolver = makeResolver({ "idp.internal.corp": ["10.20.30.40"] })
    await expect(
      UrlValidation.safeFetchPinned("https://idp.internal.corp/.well-known/openid-configuration", undefined, {
        resolve: resolver.resolve,
        transport: stub.transport,
      }),
    ).rejects.toBeInstanceOf(UrlValidation.BlockedOutboundTargetError)
    expect(stub.calls).toHaveLength(0)
  })

  it("reaches an explicitly allowlisted private host and still pins the resolved address", async () => {
    process.env[KEY] = "idp.internal.corp"
    const stub = makeTransport(() => new Response("{}", { status: 200 }))
    const resolver = makeResolver({ "idp.internal.corp": ["10.20.30.40"] })
    const response = await UrlValidation.safeFetchPinned(
      "https://idp.internal.corp/.well-known/openid-configuration",
      undefined,
      { resolve: resolver.resolve, transport: stub.transport },
    )
    expect(response.status).toBe(200)
    expect(stub.calls[0]?.connection?.address).toBe("10.20.30.40")
  })

  it("does not extend the allowlist to a redirect target outside it", async () => {
    process.env[KEY] = "idp.internal.corp"
    const stub = makeTransport((_call, index) =>
      index === 1
        ? new Response(null, { status: 302, headers: { location: "https://other.internal.corp/x" } })
        : new Response("{}", { status: 200 }),
    )
    const resolver = makeResolver({ "idp.internal.corp": ["10.20.30.40"], "other.internal.corp": ["10.9.9.9"] })
    await expect(
      UrlValidation.safeFetchPinned("https://idp.internal.corp/start", undefined, {
        resolve: resolver.resolve,
        transport: stub.transport,
      }),
    ).rejects.toBeInstanceOf(UrlValidation.BlockedOutboundTargetError)
    expect(stub.calls).toHaveLength(1)
  })
})

describe("UrlValidation.safeFetchPinned SSRF table", () => {
  for (const row of SSRF_TABLE) {
    it(`${row.blocked ? "blocks" : "pins"}: ${row.label}`, async () => {
      const stub = makeTransport((_call, index) => {
        if (row.redirectTo && index === 1) {
          return new Response(null, { status: 302, headers: { location: row.redirectTo } })
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      })

      const resolver = makeResolver(row.resolves, row.rebind)
      const call = UrlValidation.safeFetchPinned(
        row.url,
        { method: "POST" },
        { resolve: resolver.resolve, transport: stub.transport },
      )

      if (row.blocked) {
        await expect(call).rejects.toBeInstanceOf(UrlValidation.BlockedOutboundTargetError)
        const pinned = stub.calls.map((entry) => entry.connection?.address ?? "")
        expect(pinned.some((address) => BLOCKED_ADDRESSES.includes(address))).toBe(false)
        return
      }

      const response = await call
      expect(response.status).toBe(200)
      expect(stub.calls[0]?.url).toBe(row.url)
      expect(stub.calls[0]?.connection?.address).toBe(row.pinnedAddress as string)
    })
  }
})

describe("UrlValidation.safeFetchPinned DNS-rebinding regression proof", () => {
  const realFetch = globalThis.fetch
  const REBIND_URL = "https://rebind.attacker.test/rpc"
  const FIRST_ANSWER = { "rebind.attacker.test": ["93.184.216.34"] }
  const SECOND_ANSWER = { "rebind.attacker.test": ["127.0.0.1"] }

  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it("the unpinned literal-host fetch leaves the destination to a connect-time lookup (no rebinding defence)", async () => {
    const requested: string[] = []
    globalThis.fetch = mockFetch(async (input) => {
      requested.push(input.toString())
      return new Response("{}", { status: 200 })
    })

    const response = await UrlValidation.unpinnedFetchCheckingLiteralHostsOnly(REBIND_URL)

    expect(response.status).toBe(200)
    expect(requested[0]).toBe(REBIND_URL)
    expect(requested[0]).not.toContain("93.184.216.34")
  })

  it("safeFetchPinned pins the address it validated, so the second answer cannot be reached", async () => {
    const stub = okTransport()
    const resolver = makeResolver(FIRST_ANSWER, SECOND_ANSWER)

    const response = await UrlValidation.safeFetchPinned(REBIND_URL, undefined, {
      resolve: resolver.resolve,
      transport: stub.transport,
    })

    expect(response.status).toBe(200)
    expect(stub.calls[0]?.connection).toEqual({
      hostname: "rebind.attacker.test",
      address: "93.184.216.34",
      family: 4,
    })
    expect(resolver.calls.length).toBe(1)
  })

  it("keeps the host name in the request URL so TLS validates against it", async () => {
    const stub = okTransport()
    const resolver = makeResolver(FIRST_ANSWER)

    await UrlValidation.safeFetchPinned(REBIND_URL, undefined, {
      resolve: resolver.resolve,
      transport: stub.transport,
    })

    expect(stub.calls[0]?.url).toBe(REBIND_URL)
    expect(stub.calls[0]?.url).not.toContain("93.184.216.34")
  })

  it("synthesises no Host header, because the URL already carries the host name", async () => {
    const stub = okTransport()
    const resolver = makeResolver(FIRST_ANSWER)

    await UrlValidation.safeFetchPinned(
      REBIND_URL,
      { headers: { "content-type": "application/json" } },
      { resolve: resolver.resolve, transport: stub.transport },
    )

    expect(new Headers(stub.calls[0]?.init.headers).get("host")).toBeNull()
    expect(new Headers(stub.calls[0]?.init.headers).get("content-type")).toBe("application/json")
  })

  it("sends the platform User-Agent unless the caller set one", async () => {
    const stub = okTransport()
    const resolver = makeResolver(FIRST_ANSWER)
    await UrlValidation.safeFetchPinned(REBIND_URL, {}, { resolve: resolver.resolve, transport: stub.transport })
    expect(new Headers(stub.calls[0]?.init.headers).get("user-agent")).toBe(UrlValidation.DEFAULT_OUTBOUND_USER_AGENT)
    expect(UrlValidation.DEFAULT_OUTBOUND_USER_AGENT).toStartWith("Ellmgate-Platform/")

    await UrlValidation.safeFetchPinned(
      REBIND_URL,
      { headers: { "User-Agent": "Ellmgate-Alerts/1.0.0" } },
      { resolve: resolver.resolve, transport: stub.transport, userAgent: "Ellmgate-Ignored/1.0.0" },
    )
    expect(new Headers(stub.calls[1]?.init.headers).get("user-agent")).toBe("Ellmgate-Alerts/1.0.0")

    await UrlValidation.safeFetchPinned(
      REBIND_URL,
      {},
      { resolve: resolver.resolve, transport: stub.transport, userAgent: "Ellmgate-Siem-Export/1.0.0" },
    )
    expect(new Headers(stub.calls[2]?.init.headers).get("user-agent")).toBe("Ellmgate-Siem-Export/1.0.0")
  })

  it("hands the platform TLS policy to the transport", async () => {
    const stub = okTransport()
    const resolver = makeResolver(FIRST_ANSWER)

    await UrlValidation.safeFetchPinned(REBIND_URL, undefined, {
      resolve: resolver.resolve,
      transport: stub.transport,
    })

    expect(stub.calls[0]?.tls).toEqual({ minVersion: "TLSv1.2", rejectUnauthorized: true })
  })

  it("marks an IPv6 answer with the IPv6 address family", async () => {
    const stub = okTransport()
    const resolver = makeResolver({ "v6.example.test": ["2606:2800:220:1:248:1893:25c8:1946"] })

    await UrlValidation.safeFetchPinned("https://v6.example.test/rpc", undefined, {
      resolve: resolver.resolve,
      transport: stub.transport,
    })

    expect(stub.calls[0]?.connection).toEqual({
      hostname: "v6.example.test",
      address: "2606:2800:220:1:248:1893:25c8:1946",
      family: 6,
    })
    expect(stub.calls[0]?.url).toBe("https://v6.example.test/rpc")
  })
})

describe("UrlValidation.safeFetchPinned target validation", () => {
  const realFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it("rejects http:// outright", async () => {
    const stub = okTransport()
    const resolver = makeResolver({ "mcp.example.test": ["93.184.216.34"] })
    await expect(
      UrlValidation.safeFetchPinned("http://mcp.example.test/rpc", undefined, {
        resolve: resolver.resolve,
        transport: stub.transport,
      }),
    ).rejects.toBeInstanceOf(UrlValidation.BlockedOutboundTargetError)
    expect(stub.calls.length).toBe(0)
  })

  it("rejects a malformed URL", async () => {
    const stub = okTransport()
    await expect(
      UrlValidation.safeFetchPinned("not a url", undefined, { transport: stub.transport }),
    ).rejects.toBeInstanceOf(UrlValidation.BlockedOutboundTargetError)
    expect(stub.calls.length).toBe(0)
  })

  it("rejects localhost by name without consulting DNS", async () => {
    const stub = okTransport()
    const resolver = makeResolver({ localhost: ["93.184.216.34"] })
    await expect(
      UrlValidation.safeFetchPinned("https://localhost/rpc", undefined, {
        resolve: resolver.resolve,
        transport: stub.transport,
      }),
    ).rejects.toBeInstanceOf(UrlValidation.BlockedOutboundTargetError)
    expect(stub.calls.length).toBe(0)
    expect(resolver.calls.length).toBe(0)
  })

  it("rejects when the resolver returns no addresses", async () => {
    const stub = okTransport()
    const resolver = makeResolver({ "mcp.example.test": [] })
    await expect(
      UrlValidation.safeFetchPinned("https://mcp.example.test/rpc", undefined, {
        resolve: resolver.resolve,
        transport: stub.transport,
      }),
    ).rejects.toBeInstanceOf(UrlValidation.BlockedOutboundTargetError)
    expect(stub.calls.length).toBe(0)
  })

  it("rejects when the resolver returns something that is not an IP literal", async () => {
    const stub = okTransport()
    const resolver = makeResolver({ "mcp.example.test": ["another.host.test"] })
    await expect(
      UrlValidation.safeFetchPinned("https://mcp.example.test/rpc", undefined, {
        resolve: resolver.resolve,
        transport: stub.transport,
      }),
    ).rejects.toBeInstanceOf(UrlValidation.BlockedOutboundTargetError)
  })

  it("rejects when any resolved address is private, not merely the first", async () => {
    const stub = okTransport()
    const resolver = makeResolver({ "mcp.example.test": ["93.184.216.34", "10.0.0.7"] })
    await expect(
      UrlValidation.safeFetchPinned("https://mcp.example.test/rpc", undefined, {
        resolve: resolver.resolve,
        transport: stub.transport,
      }),
    ).rejects.toBeInstanceOf(UrlValidation.BlockedOutboundTargetError)
    expect(stub.calls.length).toBe(0)
  })

  it("blocks IPv4 and IPv6 multicast answers", async () => {
    const v4 = makeResolver({ "mcp.example.test": ["224.0.0.1"] })
    await expect(
      UrlValidation.safeFetchPinned("https://mcp.example.test/rpc", undefined, {
        resolve: v4.resolve,
        transport: okTransport().transport,
      }),
    ).rejects.toBeInstanceOf(UrlValidation.BlockedOutboundTargetError)

    const v6 = makeResolver({ "mcp.example.test": ["ff02::1"] })
    await expect(
      UrlValidation.safeFetchPinned("https://mcp.example.test/rpc", undefined, {
        resolve: v6.resolve,
        transport: okTransport().transport,
      }),
    ).rejects.toBeInstanceOf(UrlValidation.BlockedOutboundTargetError)
  })

  it("blocks link-local IPv6 (fe80::/10) answers", async () => {
    const resolver = makeResolver({ "mcp.example.test": ["fe80::1"] })
    await expect(
      UrlValidation.safeFetchPinned("https://mcp.example.test/rpc", undefined, {
        resolve: resolver.resolve,
        transport: okTransport().transport,
      }),
    ).rejects.toBeInstanceOf(UrlValidation.BlockedOutboundTargetError)
  })

  it("blocks a private IPv4 literal target without consulting DNS", async () => {
    const stub = okTransport()
    const resolver = makeResolver({})
    await expect(
      UrlValidation.safeFetchPinned("https://192.168.1.10/rpc", undefined, {
        resolve: resolver.resolve,
        transport: stub.transport,
      }),
    ).rejects.toBeInstanceOf(UrlValidation.BlockedOutboundTargetError)
    expect(resolver.calls.length).toBe(0)
    expect(stub.calls.length).toBe(0)
  })

  it("blocks a bracketed private IPv6 literal target", async () => {
    await expect(
      UrlValidation.safeFetchPinned("https://[fd00::1]/rpc", undefined, { transport: okTransport().transport }),
    ).rejects.toBeInstanceOf(UrlValidation.BlockedOutboundTargetError)
  })

  it("allows a public IPv4 literal target and leaves the URL untouched", async () => {
    const stub = okTransport()
    const resolver = makeResolver({})
    const response = await UrlValidation.safeFetchPinned("https://93.184.216.34/rpc", undefined, {
      resolve: resolver.resolve,
      transport: stub.transport,
    })
    expect(response.status).toBe(200)
    expect(stub.calls[0]?.url).toBe("https://93.184.216.34/rpc")
    expect(stub.calls[0]?.connection).toBeUndefined()
    expect(resolver.calls.length).toBe(0)
  })

  it("preserves the port, path and query while pinning the resolved address", async () => {
    const stub = okTransport()
    const resolver = makeResolver({ "mcp.example.test": ["93.184.216.34"] })
    await UrlValidation.safeFetchPinned("https://mcp.example.test:8443/rpc?a=1", undefined, {
      resolve: resolver.resolve,
      transport: stub.transport,
    })
    expect(stub.calls[0]?.url).toBe("https://mcp.example.test:8443/rpc?a=1")
    expect(stub.calls[0]?.connection?.address).toBe("93.184.216.34")
  })

  it("re-validates every redirect hop and caps the chain", async () => {
    const stub = makeTransport(
      (_call, index) =>
        new Response(null, { status: 302, headers: { location: `https://hop${index}.example.test/next` } }),
    )
    const resolver = makeResolver({
      "start.example.test": ["93.184.216.34"],
      "hop1.example.test": ["93.184.216.34"],
      "hop2.example.test": ["93.184.216.34"],
      "hop3.example.test": ["93.184.216.34"],
      "hop4.example.test": ["93.184.216.34"],
    })
    await expect(
      UrlValidation.safeFetchPinned("https://start.example.test/rpc", undefined, {
        resolve: resolver.resolve,
        transport: stub.transport,
      }),
    ).rejects.toThrow(/redirect/i)
    expect(stub.calls.length).toBe(4)
  })

  it("follows a public-to-public redirect and pins each hop separately", async () => {
    const stub = makeTransport((_call, index) => {
      if (index === 1) {
        return new Response(null, { status: 302, headers: { location: "https://second.example.test/final" } })
      }
      return new Response("{}", { status: 200 })
    })
    const resolver = makeResolver({
      "first.example.test": ["93.184.216.34"],
      "second.example.test": ["93.184.216.35"],
    })
    const response = await UrlValidation.safeFetchPinned("https://first.example.test/rpc", undefined, {
      resolve: resolver.resolve,
      transport: stub.transport,
    })
    expect(response.status).toBe(200)
    expect(stub.calls.map((entry) => entry.url)).toEqual([
      "https://first.example.test/rpc",
      "https://second.example.test/final",
    ])
    expect(stub.calls.map((entry) => entry.connection?.address)).toEqual(["93.184.216.34", "93.184.216.35"])
  })

  it("does not alter the unpinned literal-host fetch for a public host", async () => {
    globalThis.fetch = mockFetch(async () => new Response("{}", { status: 200 }))
    const response = await UrlValidation.unpinnedFetchCheckingLiteralHostsOnly(
      "https://accounts.google.com/.well-known/openid-configuration",
    )
    expect(response.status).toBe(200)
  })
})
