import { describe, expect, test } from "bun:test"
import path from "path"
import z from "zod"
import { FixtureUrl } from "../testing/credential-fixtures"
import { NetworkProxy } from "./network-proxy"

const FIXTURE = path.join(import.meta.dir, "../../test/fixtures/network-proxy/managed-proxy.json")

const UrlCase = z.union([
  z.strictObject({ name: z.string(), input: FixtureUrl, canonical: z.string() }),
  z.strictObject({ name: z.string(), input: FixtureUrl, error: NetworkProxy.UrlErrorCode }),
])
const BypassCase = z.union([
  z.strictObject({ name: z.string(), input: z.string(), canonical: z.string() }),
  z.strictObject({ name: z.string(), input: z.string(), error: NetworkProxy.BypassErrorCode }),
])
const DocumentCase = z.union([
  z.strictObject({ name: z.string(), input: z.unknown(), canonical: z.record(z.string(), z.unknown()) }),
  z.strictObject({ name: z.string(), input: z.unknown(), error: z.literal(true) }),
])
const Fixture = z.strictObject({
  urls: z.array(UrlCase),
  bypass: z.array(BypassCase),
  documents: z.array(DocumentCase),
})

const fixture = Fixture.parse(await Bun.file(FIXTURE).json())

describe("NetworkProxy URL golden fixtures", () => {
  test("cover every rejection reason", () => {
    const codes = new Set(fixture.urls.flatMap((entry) => ("error" in entry ? [entry.error] : [])))
    expect([...codes].sort()).toEqual([...NetworkProxy.UrlErrorCode.options].sort())
  })

  for (const entry of fixture.urls) {
    test(entry.name, () => {
      const result = NetworkProxy.canonicaliseUrl(entry.input)
      if ("canonical" in entry) {
        expect(result).toEqual({ ok: true, value: entry.canonical })
        expect(NetworkProxy.canonicaliseUrl(entry.canonical)).toEqual({ ok: true, value: entry.canonical })
      } else {
        expect(result).toEqual({ ok: false, error: entry.error })
      }
    })
  }
})

describe("NetworkProxy bypass golden fixtures", () => {
  test("cover every rejection reason", () => {
    const codes = new Set(fixture.bypass.flatMap((entry) => ("error" in entry ? [entry.error] : [])))
    expect([...codes].sort()).toEqual([...NetworkProxy.BypassErrorCode.options].sort())
  })

  for (const entry of fixture.bypass) {
    test(entry.name, () => {
      const result = NetworkProxy.canonicaliseBypassEntry(entry.input)
      if ("canonical" in entry) {
        expect(result).toEqual({ ok: true, value: entry.canonical })
        expect(NetworkProxy.canonicaliseBypassEntry(entry.canonical)).toEqual({ ok: true, value: entry.canonical })
      } else {
        expect(result).toEqual({ ok: false, error: entry.error })
      }
    })
  }
})

describe("NetworkProxy.Managed golden fixtures", () => {
  for (const entry of fixture.documents) {
    test(entry.name, () => {
      const result = NetworkProxy.Managed.safeParse(entry.input)
      if ("canonical" in entry) {
        expect(result.success).toBe(true)
        expect(result.data).toEqual(entry.canonical as NetworkProxy.Managed)
      } else {
        expect(result.success).toBe(false)
      }
    })
  }
})

describe("NetworkProxy.Managed", () => {
  test("rejects more bypass entries than the limit", () => {
    const bypass = Array.from({ length: NetworkProxy.LIMITS.bypassMaxEntries + 1 }, (_, index) => `host${index}.corp`)
    expect(NetworkProxy.Managed.safeParse({ url: "http://proxy.corp:8080", bypass }).success).toBe(false)
  })

  test("rejects credentials longer than the limits", () => {
    const username = "u".repeat(NetworkProxy.LIMITS.usernameMaxLength + 1)
    const password = "p".repeat(NetworkProxy.LIMITS.passwordMaxLength + 1)
    expect(
      NetworkProxy.Managed.safeParse({ url: "http://proxy.corp", credentials: { username, password: "x" } }).success,
    ).toBe(false)
    expect(
      NetworkProxy.Managed.safeParse({ url: "http://proxy.corp", credentials: { username: "u", password } }).success,
    ).toBe(false)
  })
})

describe("NetworkProxy.Update", () => {
  test("accepts a disabled proxy with no URL", () => {
    const parsed = NetworkProxy.Update.parse({ enabled: false, url: null, bypass: [] })
    expect(parsed).toEqual({ enabled: false, url: null, bypass: [] })
  })

  test("requires a URL when the proxy is enabled", () => {
    expect(NetworkProxy.Update.safeParse({ enabled: true, url: null, bypass: [] }).success).toBe(false)
  })

  test("normalises the URL and bypass list", () => {
    const parsed = NetworkProxy.Update.parse({
      enabled: true,
      url: "HTTP://Proxy.Corp:8080/",
      bypass: ["*.corp", "corp", " 10.0.0.0/8 "],
    })
    expect(parsed).toEqual({ enabled: true, url: "http://proxy.corp:8080", bypass: ["corp", "10.0.0.0/8"] })
  })

  test("distinguishes keeping, replacing and clearing credentials", () => {
    expect(NetworkProxy.Update.parse({ enabled: false, url: null, bypass: [] }).credentials).toBeUndefined()
    expect(
      NetworkProxy.Update.parse({ enabled: false, url: null, bypass: [], credentials: null }).credentials,
    ).toBeNull()
    expect(
      NetworkProxy.Update.parse({
        enabled: true,
        url: "http://proxy.corp",
        bypass: [],
        credentials: { username: "svc", password: "secret" },
      }).credentials,
    ).toEqual({ username: "svc", password: "secret" })
  })

  test("carries the proxy name resolution switch as a boolean only", () => {
    expect(NetworkProxy.Update.parse({ enabled: false, url: null, bypass: [] }).proxyResolvesNames).toBeUndefined()
    expect(
      NetworkProxy.Update.parse({ enabled: true, url: "http://proxy.corp", bypass: [], proxyResolvesNames: true })
        .proxyResolvesNames,
    ).toBe(true)
    expect(
      NetworkProxy.Update.safeParse({ enabled: true, url: "http://proxy.corp", bypass: [], proxyResolvesNames: "yes" })
        .success,
    ).toBe(false)
  })

  test("rejects unknown keys so a tenant or credential flag cannot be smuggled in", () => {
    expect(NetworkProxy.Update.safeParse({ enabled: false, url: null, bypass: [], tenantId: "other" }).success).toBe(
      false,
    )
    expect(
      NetworkProxy.Update.safeParse({ enabled: false, url: null, bypass: [], credentialsConfigured: true }).success,
    ).toBe(false)
  })
})

describe("NetworkProxy.Settings", () => {
  test("never carries credential material", () => {
    const shape = Object.keys(NetworkProxy.Settings.shape).sort()
    expect(shape).toEqual([
      "bypass",
      "credentialsConfigured",
      "enabled",
      "proxyResolvesNames",
      "shareCredentialsWithTools",
      "updatedAt",
      "url",
    ])
    expect(
      NetworkProxy.Settings.safeParse({
        enabled: true,
        url: "http://proxy.corp",
        bypass: [],
        credentialsConfigured: true,
        shareCredentialsWithTools: false,
        proxyResolvesNames: false,
        updatedAt: null,
        credentials: { username: "svc", password: "secret" },
      }).success,
    ).toBe(false)
  })
})
