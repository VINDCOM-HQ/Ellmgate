import { describe, expect, it } from "bun:test"
import { UrlValidation } from "./url-validation"

const ok: UrlValidation.PinnedTransport = async () => new Response("ok", { status: 200 })

function redirecting(): UrlValidation.PinnedTransport {
  return async () => new Response(null, { status: 302, headers: { location: "https://feeds.example.test/next" } })
}

const publicHost: UrlValidation.AddressResolver = async (hostname) =>
  hostname === "private.example.test" ? ["10.0.0.7"] : hostname === "empty.example.test" ? [] : ["93.184.216.34"]

async function codeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work
    return "none"
  } catch (error) {
    return error instanceof UrlValidation.BlockedOutboundTargetError ? error.code : "other"
  }
}

describe("UrlValidation.BlockedOutboundTargetError codes", () => {
  it("names why a pinned fetch was refused with a typed code", async () => {
    const fetchPinned = (url: string, transport = ok, maxRedirects?: number) =>
      UrlValidation.safeFetchPinned(url, undefined, {
        resolve: publicHost,
        transport,
        ...(maxRedirects === undefined ? {} : { maxRedirects }),
      })
    expect(await codeOf(fetchPinned("not a url"))).toBe("invalid_url")
    expect(await codeOf(fetchPinned("http://feeds.example.test/list"))).toBe("https_required")
    expect(await codeOf(fetchPinned("https://private.example.test/list"))).toBe("blocked_address")
    expect(await codeOf(fetchPinned("https://empty.example.test/list"))).toBe("blocked_address")
    expect(await codeOf(fetchPinned("https://localhost/list"))).toBe("blocked_address")
    expect(await codeOf(fetchPinned("https://feeds.example.test/list", redirecting(), 1))).toBe("too_many_redirects")
    expect(await codeOf(fetchPinned("https://feeds.example.test/list"))).toBe("none")
  })

  it("carries a fixed message for each code", () => {
    const error = new UrlValidation.BlockedOutboundTargetError("blocked_address")
    expect(error.code).toBe("blocked_address")
    expect(error.message).toBe("Outbound request target is not a permitted public address")
    expect(() => UrlValidation.assertResolvedAddressAllowed("127.0.0.1")).toThrow(error.message)
  })
})
