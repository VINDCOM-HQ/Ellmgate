import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import {
  UNKNOWN_CLIENT_ADDRESS,
  bindRequestClientAddress,
  requestClientAddress,
  clientAddressOf,
  isDirectCallerPath,
  isPrivatePeer,
  socketFallbackAllowed,
} from "#lib/server/client-address.ts"

describe("clientAddressOf", () => {
  it("returns the trimmed address", () => {
    expect(clientAddressOf(() => " 203.0.113.7 ")).toBe("203.0.113.7")
  })

  it("answers unknown for a throwing, empty or missing address", () => {
    expect(
      clientAddressOf(() => {
        throw new Error("absent")
      }),
    ).toBe(UNKNOWN_CLIENT_ADDRESS)
    expect(clientAddressOf(() => "")).toBe(UNKNOWN_CLIENT_ADDRESS)
    expect(clientAddressOf(() => undefined)).toBe(UNKNOWN_CLIENT_ADDRESS)
  })
})

describe("clientAddressOf with a socket fallback", () => {
  const throwing = () => {
    throw new Error("absent")
  }

  it("uses the fallback only when the adapter gives no address", () => {
    expect(clientAddressOf(throwing, () => " 10.0.0.9 ")).toBe("10.0.0.9")
    expect(
      clientAddressOf(
        () => "",
        () => "10.0.0.9",
      ),
    ).toBe("10.0.0.9")
    expect(
      clientAddressOf(
        () => "203.0.113.7",
        () => "10.0.0.9",
      ),
    ).toBe("203.0.113.7")
  })

  it("answers unknown when the fallback has nothing either", () => {
    expect(clientAddressOf(throwing, () => undefined)).toBe(UNKNOWN_CLIENT_ADDRESS)
    expect(clientAddressOf(throwing, () => "  ")).toBe(UNKNOWN_CLIENT_ADDRESS)
    expect(clientAddressOf(throwing, throwing)).toBe(UNKNOWN_CLIENT_ADDRESS)
  })
})

describe("socketFallbackAllowed", () => {
  const GATEWAY = "/internal/v1/gateway/enrollment-revocations"

  it("allows the socket address on a direct-caller route only when the configured header is missing", () => {
    const headers = new Headers({ "X-Forwarded-For": "198.51.100.4" })
    expect(socketFallbackAllowed("X-Forwarded-For", new Headers(), GATEWAY)).toBe(true)
    expect(socketFallbackAllowed("x-forwarded-for", headers, GATEWAY)).toBe(false)
    expect(socketFallbackAllowed("X-Forwarded-For", new Headers(), "/api/v1/models")).toBe(false)
  })

  it("always allows it when no address header is configured", () => {
    expect(socketFallbackAllowed(undefined, new Headers(), "/api/v1/models")).toBe(true)
    expect(socketFallbackAllowed("  ", new Headers(), "/api/v1/models")).toBe(true)
  })
})

describe("isDirectCallerPath", () => {
  it.each([
    "/internal/v1/gateway/enrollment-revocations",
    "/internal/v1/gateway/users/y/quota/checks",
    "/internal/v1/extension-service/status",
    "/api/v1/device/bot-host/audit-events",
    "/api/v1/device/bot-host/delegations",
    "/api/v1/device/bot-host/identity-changes",
    "/api/v1/device/bot-host/lease",
    "/api/v1/device/bot-host/lease/renewals",
    "/api/v1/device/bot-host/revocations",
    "/api/v1/device/bot-host/turn-config",
  ])("treats %p as a direct-caller route", (path) => {
    expect(isDirectCallerPath(path)).toBe(true)
  })

  it.each([
    "/api/v1/models",
    "/api/v1/browser-sessions",
    "/api/v1/device/bootstrap",
    "/api/v1/device/bot-host/key-rotations",
    "/api/v1/device/bot-host/delegations/extra",
    "/api/v1/device/memory",
    "/api/v1/device/bot-host/turn-config/x",
    "/internal/v1/gateway",
  ])("does not treat %p as a direct-caller route", (path) => {
    expect(isDirectCallerPath(path)).toBe(false)
  })
})

describe("clientAddressOf reports a fallback", () => {
  it("calls the notice only when the fallback supplied the address", () => {
    const notes: string[] = []
    const note = () => notes.push("fallback")
    const throwing = () => {
      throw new Error("absent")
    }
    expect(
      clientAddressOf(
        () => "203.0.113.7",
        () => "10.0.0.9",
        note,
      ),
    ).toBe("203.0.113.7")
    expect(clientAddressOf(throwing, () => undefined, note)).toBe(UNKNOWN_CLIENT_ADDRESS)
    expect(notes).toEqual([])
    expect(clientAddressOf(throwing, () => "10.0.0.9", note)).toBe("10.0.0.9")
    expect(notes).toEqual(["fallback"])
  })
})

describe("isPrivatePeer", () => {
  it.each([
    "10.1.2.3",
    "127.0.0.1",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.0.10",
    "100.64.0.1",
    "169.254.1.1",
    "::1",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "::ffff:10.0.0.1",
  ])("treats %p as a private peer", (address) => {
    expect(isPrivatePeer(address)).toBe(true)
  })

  it.each(["203.0.113.7", "172.32.0.1", "8.8.8.8", "2001:db8::1", "::ffff:8.8.8.8", "unknown", "not-an-ip"])(
    "treats %p as public or not an address",
    (address) => {
      expect(isPrivatePeer(address)).toBe(false)
    },
  )
})

describe("requestClientAddress", () => {
  it("returns the address the hook bound to that request", () => {
    const request = new Request("http://console.test/api/v1/users")
    bindRequestClientAddress(request, "203.0.113.7")
    expect(requestClientAddress(request)).toBe("203.0.113.7")
  })

  it("is unknown for a request the hook never saw and never reads a client header", () => {
    const request = new Request("http://console.test/api/v1/users", {
      headers: { "x-client-address": "198.51.100.1", "x-forwarded-for": "198.51.100.2", "x-real-ip": "198.51.100.3" },
    })
    expect(requestClientAddress(request)).toBe(UNKNOWN_CLIENT_ADDRESS)
  })

  it("keeps each request's own address", () => {
    const first = new Request("http://console.test/a")
    const second = new Request("http://console.test/b")
    bindRequestClientAddress(first, "203.0.113.1")
    bindRequestClientAddress(second, "203.0.113.2")
    expect([requestClientAddress(first), requestClientAddress(second)]).toEqual(["203.0.113.1", "203.0.113.2"])
  })
})

describe("client address source", () => {
  const SOURCE_ROOT = join(import.meta.dir, "..", "..")
  const STAMPED_HEADER = ["x", "client", "address"].join("-")

  function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((entry) => {
      const path = join(dir, entry)
      if (statSync(path).isDirectory()) return sources(path)
      return /\.(ts|svelte)$/.test(path) && !path.endsWith("client-address.test.ts") ? [path] : []
    })
  }

  it("is never stamped into or read from a request header", () => {
    const stamped = sources(SOURCE_ROOT).filter((path) => readFileSync(path, "utf8").includes(STAMPED_HEADER))
    expect(stamped).toEqual([])
  })
})
