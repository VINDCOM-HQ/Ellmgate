import { afterEach, describe, expect, it } from "bun:test"
import { UrlValidation } from "./url-validation"

function mockFetch(handler: (input: Parameters<typeof fetch>[0]) => Promise<Response>): typeof fetch {
  return Object.assign(handler, { preconnect: globalThis.fetch.preconnect })
}

describe("UrlValidation.normalizeBaseUrl", () => {
  it("strips a single trailing slash", () => {
    expect(UrlValidation.normalizeBaseUrl("https://x.com/")).toBe("https://x.com")
  })

  it("strips multiple trailing slashes", () => {
    expect(UrlValidation.normalizeBaseUrl("https://x.com///")).toBe("https://x.com")
  })

  it("trims surrounding whitespace", () => {
    expect(UrlValidation.normalizeBaseUrl("  https://x.com/  ")).toBe("https://x.com")
  })

  it("leaves a clean URL untouched", () => {
    expect(UrlValidation.normalizeBaseUrl("https://x.com")).toBe("https://x.com")
  })

  it("preserves a path without trailing slash", () => {
    expect(UrlValidation.normalizeBaseUrl("https://x.com/base")).toBe("https://x.com/base")
  })
})

describe("UrlValidation.joinUrl", () => {
  it("joins with exactly one slash when base has a trailing slash", () => {
    expect(UrlValidation.joinUrl("https://x.com/", "/api/v1/device/bootstrap")).toBe(
      "https://x.com/api/v1/device/bootstrap",
    )
  })

  it("joins with exactly one slash when neither side has a slash", () => {
    expect(UrlValidation.joinUrl("https://x.com", "api/v1/device/bootstrap")).toBe(
      "https://x.com/api/v1/device/bootstrap",
    )
  })

  it("collapses doubled slashes on both sides", () => {
    expect(UrlValidation.joinUrl("https://x.com//", "//api")).toBe("https://x.com/api")
  })

  it("trims whitespace on the base", () => {
    expect(UrlValidation.joinUrl("  https://x.com/  ", "api")).toBe("https://x.com/api")
  })

  it("preserves query strings on the path", () => {
    expect(UrlValidation.joinUrl("https://x.com/", "api/config?hostname=h1")).toBe(
      "https://x.com/api/config?hostname=h1",
    )
  })
})

describe("UrlValidation.assertNotInternal (SSRF guard)", () => {
  it("rejects non-HTTPS schemes", () => {
    expect(() => UrlValidation.assertNotInternal("http://login.microsoftonline.com")).toThrow(/HTTPS/)
    expect(() => UrlValidation.assertNotInternal("file:///etc/passwd")).toThrow()
  })

  it("rejects a malformed URL", () => {
    expect(() => UrlValidation.assertNotInternal("not a url")).toThrow(/Invalid URL/)
  })

  it("allows public OIDC provider hosts", () => {
    expect(() => UrlValidation.assertNotInternal("https://login.microsoftonline.com/common/v2.0")).not.toThrow()
    expect(() =>
      UrlValidation.assertNotInternal("https://accounts.google.com/.well-known/openid-configuration"),
    ).not.toThrow()
    expect(() => UrlValidation.assertNotInternal("https://dev-abc.okta.com")).not.toThrow()
    expect(() => UrlValidation.assertNotInternal("https://tenant.auth0.com")).not.toThrow()
    expect(() => UrlValidation.assertNotInternal("https://keycloak.example.com/realms/x")).not.toThrow()
  })

  it("allows a public IPv4 literal host", () => {
    expect(() => UrlValidation.assertNotInternal("https://8.8.8.8/jwks")).not.toThrow()
  })

  it("rejects IPv4-mapped IPv6 metadata literal [::ffff:169.254.169.254]", () => {
    expect(() => UrlValidation.assertNotInternal("https://[::ffff:169.254.169.254]/latest/meta-data")).toThrow()
  })

  it("rejects compressed-hex IPv4-mapped IPv6 metadata literal [::ffff:a9fe:a9fe]", () => {
    expect(() => UrlValidation.assertNotInternal("https://[::ffff:a9fe:a9fe]/")).toThrow()
  })

  it("rejects 0.0.0.0 (0/8)", () => {
    expect(() => UrlValidation.assertNotInternal("https://0.0.0.0/")).toThrow()
  })

  it("rejects IPv6 unique-local [fd00::1] (fc00::/7)", () => {
    expect(() => UrlValidation.assertNotInternal("https://[fd00::1]/")).toThrow()
  })

  it("rejects metadata.google.internal", () => {
    expect(() => UrlValidation.assertNotInternal("https://metadata.google.internal/computeMetadata/v1/")).toThrow()
  })

  it("rejects metadata.goog", () => {
    expect(() => UrlValidation.assertNotInternal("https://metadata.goog/")).toThrow()
  })

  it("rejects Alibaba metadata literal 100.100.100.200 (100.64/10)", () => {
    expect(() => UrlValidation.assertNotInternal("https://100.100.100.200/latest/meta-data")).toThrow()
  })

  it("rejects the canonical AWS/GCP/Azure metadata IP 169.254.169.254", () => {
    expect(() => UrlValidation.assertNotInternal("https://169.254.169.254/latest/meta-data")).toThrow()
  })

  it("rejects loopback and RFC1918 ranges", () => {
    expect(() => UrlValidation.assertNotInternal("https://127.0.0.1/")).toThrow()
    expect(() => UrlValidation.assertNotInternal("https://10.0.0.5/")).toThrow()
    expect(() => UrlValidation.assertNotInternal("https://172.16.5.5/")).toThrow()
    expect(() => UrlValidation.assertNotInternal("https://172.31.255.255/")).toThrow()
    expect(() => UrlValidation.assertNotInternal("https://192.168.1.1/")).toThrow()
    expect(() => UrlValidation.assertNotInternal("https://[::1]/")).toThrow()
    expect(() => UrlValidation.assertNotInternal("https://localhost/")).toThrow()
  })

  it("does NOT reject 172.15.x or 172.32.x (just outside 172.16/12)", () => {
    expect(() => UrlValidation.assertNotInternal("https://172.15.0.1/")).not.toThrow()
    expect(() => UrlValidation.assertNotInternal("https://172.32.0.1/")).not.toThrow()
  })

  it("rejects link-local IPv6 fe80::/10 and reserved 240/4", () => {
    expect(() => UrlValidation.assertNotInternal("https://[fe80::1]/")).toThrow()
    expect(() => UrlValidation.assertNotInternal("https://240.0.0.1/")).toThrow()
  })
})

describe("UrlValidation.assertNotInternal env allowlist (opt-in, default OFF)", () => {
  const KEY = "ENTERPRISE_SSRF_ALLOWLIST_HOSTS"
  const original = process.env[KEY]

  afterEach(() => {
    if (original === undefined) {
      delete process.env[KEY]
    } else {
      process.env[KEY] = original
    }
  })

  it("blocks an on-prem RFC1918 IdP by default (allowlist empty)", () => {
    delete process.env[KEY]
    expect(() => UrlValidation.assertNotInternal("https://192.168.50.10/realms/corp")).toThrow()
  })

  it("permits an explicitly allowlisted private host", () => {
    process.env[KEY] = "192.168.50.10, idp.internal.corp"
    expect(() => UrlValidation.assertNotInternal("https://192.168.50.10/realms/corp")).not.toThrow()
  })

  it("does not permit a private host outside the allowlist", () => {
    process.env[KEY] = "192.168.50.10"
    expect(() => UrlValidation.assertNotInternal("https://192.168.99.99/")).toThrow()
  })
})

describe("UrlValidation.unpinnedFetchCheckingLiteralHostsOnly (manual redirect revalidation)", () => {
  const realFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it("rejects an initial URL pointing to an internal host before any fetch", async () => {
    let fetched = false
    globalThis.fetch = mockFetch(async () => {
      fetched = true
      return new Response("{}", { status: 200 })
    })
    await expect(UrlValidation.unpinnedFetchCheckingLiteralHostsOnly("https://169.254.169.254/")).rejects.toThrow()
    expect(fetched).toBe(false)
  })

  it("rejects a public host that 302-redirects to an internal target", async () => {
    globalThis.fetch = mockFetch(async (input) => {
      const url = input.toString()
      if (url.startsWith("https://accounts.google.com")) {
        return new Response(null, { status: 302, headers: { location: "https://169.254.169.254/latest/meta-data" } })
      }
      return new Response("{}", { status: 200 })
    })
    await expect(
      UrlValidation.unpinnedFetchCheckingLiteralHostsOnly(
        "https://accounts.google.com/.well-known/openid-configuration",
      ),
    ).rejects.toThrow()
  })

  it("follows a public-to-public redirect and returns the final response", async () => {
    globalThis.fetch = mockFetch(async (input) => {
      const url = input.toString()
      if (url === "https://accounts.google.com/start") {
        return new Response(null, { status: 302, headers: { location: "https://www.googleapis.com/jwks" } })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    })
    const res = await UrlValidation.unpinnedFetchCheckingLiteralHostsOnly("https://accounts.google.com/start")
    expect(res.status).toBe(200)
  })

  it("caps redirect chains at 3 hops", async () => {
    let hop = 0
    globalThis.fetch = mockFetch(async () => {
      hop += 1
      return new Response(null, {
        status: 302,
        headers: { location: `https://hop${hop}.googleapis.com/next` },
      })
    })
    await expect(
      UrlValidation.unpinnedFetchCheckingLiteralHostsOnly("https://accounts.google.com/start"),
    ).rejects.toThrow(/redirect hops/)
  })
})

describe("UrlValidation.assertResolvedAddressAllowed", () => {
  it("accepts public IPv4 and IPv6 literals", () => {
    expect(() => UrlValidation.assertResolvedAddressAllowed("93.184.216.34")).not.toThrow()
    expect(() => UrlValidation.assertResolvedAddressAllowed("2606:2800:220:1:248:1893:25c8:1946")).not.toThrow()
  })

  it("rejects loopback, private, link-local, unique-local, unspecified and multicast", () => {
    for (const address of [
      "127.0.0.1",
      "::1",
      "10.0.0.5",
      "172.16.0.1",
      "192.168.1.1",
      "169.254.169.254",
      "fd00::1",
      "fe80::1",
      "0.0.0.0",
      "::",
      "224.0.0.1",
      "ff02::1",
      "::ffff:169.254.169.254",
    ]) {
      expect(() => UrlValidation.assertResolvedAddressAllowed(address)).toThrow(
        UrlValidation.BlockedOutboundTargetError,
      )
    }
  })

  it("rejects a value that is not an IP literal at all", () => {
    expect(() => UrlValidation.assertResolvedAddressAllowed("evil.example.test")).toThrow(
      UrlValidation.BlockedOutboundTargetError,
    )
  })
})

describe("UrlValidation.validateAdminConsoleUrl", () => {
  it("returns the canonical console URL", () => {
    expect(UrlValidation.validateAdminConsoleUrl("HTTPS://Console.Example.com:443/Tenant/")).toEqual({
      valid: true,
      url: "https://console.example.com/Tenant",
      identity: { canonical: "https://console.example.com/Tenant" },
    })
  })

  it("rejects URLs the canonicaliser rejects with the reason", () => {
    for (const [input, code] of [
      ["https://admin@console.example.com", "userinfo"],
      ["https://console.example.com/?tenant=1", "query"],
      ["https://console.example.com/#x", "fragment"],
      ["ftp://console.example.com", "scheme"],
    ] as const) {
      const result = UrlValidation.validateAdminConsoleUrl(input)
      expect(result.valid).toBe(false)
      if (!result.valid) expect(result.error).toContain(code)
    }
  })
})

describe("OutboundUrlError", () => {
  const originalFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  function reasonOf(url: string): string | undefined {
    try {
      UrlValidation.assertNotInternal(url)
      return undefined
    } catch (error) {
      expect(error).toBeInstanceOf(UrlValidation.OutboundUrlError)
      return error instanceof UrlValidation.OutboundUrlError ? error.reason : "untyped"
    }
  }

  it("classifies every assertNotInternal rejection with a typed reason and keeps the message", () => {
    expect(reasonOf("not a url")).toBe("invalid_url")
    expect(reasonOf("http://idp.example")).toBe("https_required")
    expect(reasonOf("https://localhost/x")).toBe("internal_host")
    expect(reasonOf("https://10.0.0.1/x")).toBe("private_ipv4")
    expect(reasonOf("https://[fd00::1]/x")).toBe("private_ipv6")
    expect(reasonOf("https://idp.example/x")).toBeUndefined()
    expect(new UrlValidation.OutboundUrlError("https_required").message).toBe(
      UrlValidation.OUTBOUND_URL_ERROR_MESSAGES.https_required,
    )
  })

  it("classifies a redirect loop in the unpinned literal-host fetch", async () => {
    globalThis.fetch = (async () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://idp.example/again" },
      })) as unknown as typeof fetch
    const failure = await UrlValidation.unpinnedFetchCheckingLiteralHostsOnly("https://idp.example/start").catch(
      (error: unknown) => error,
    )
    expect(failure).toBeInstanceOf(UrlValidation.OutboundUrlError)
    expect(failure).toMatchObject({ reason: "too_many_redirects", name: "OutboundUrlError" })
  })
})
