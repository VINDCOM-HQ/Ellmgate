import { describe, expect, test } from "bun:test"
import path from "node:path"
import { CredentialVersion } from "./credential-version"
import { UserKeyDocuments } from "../enrollment/user-key-documents"

type Named<T> = T & { readonly name: string }
type Fixture = {
  readonly claim: string
  readonly feedKind: string
  readonly feedEntries: { readonly valid: Named<{ value: unknown }>[]; readonly invalid: Named<{ value: unknown }>[] }
  readonly consoleTokenVectors: Named<{ cv: unknown; current: number; stale: boolean }>[]
  readonly followerConsoleTokenVectors: Named<{ cv: unknown; known: number | null; stale: boolean }>[]
  readonly epochWriteVectors: Named<{ nowMs: number; tokensValidAfter: string; epochSeconds: number }>[]
  readonly idpTokenVectors: Named<{ iat: number | null; epochSeconds: number | null; stale: boolean }>[]
}

const fixture = (await Bun.file(
  path.join(import.meta.dir, "../../test/fixtures/auth/credential-version.json"),
).json()) as Fixture

describe("CredentialVersion shared names", () => {
  test("the claim and feed kind match the fixture the gateway reads", () => {
    expect(CredentialVersion.CLAIM).toBe(fixture.claim)
    expect(CredentialVersion.FEED_KIND).toBe(fixture.feedKind)
  })
})

describe("CredentialVersion.FeedEntry", () => {
  test.each(fixture.feedEntries.valid.map((entry) => [entry.name, entry.value] as const))("accepts %s", (_, value) => {
    expect(CredentialVersion.FeedEntry.safeParse(value).success).toBe(true)
    expect(UserKeyDocuments.RevocationEntryV2.safeParse(value).success).toBe(true)
  })

  test.each(fixture.feedEntries.invalid.map((entry) => [entry.name, entry.value] as const))(
    "refuses %s",
    (_, value) => {
      expect(CredentialVersion.FeedEntry.safeParse(value).success).toBe(false)
      expect(UserKeyDocuments.RevocationEntryV2.safeParse(value).success).toBe(false)
    },
  )

  test("is served to every gateway without a capability gate", () => {
    expect(UserKeyDocuments.CAPABILITY_GATED_KINDS[CredentialVersion.FEED_KIND]).toBeUndefined()
  })
})

describe("CredentialVersion decisions", () => {
  test.each(fixture.consoleTokenVectors.map((v) => [v.name, v] as const))("console: %s", (_, vector) => {
    expect(CredentialVersion.consoleTokenStale(vector.cv ?? undefined, vector.current)).toBe(vector.stale)
  })

  test.each(fixture.followerConsoleTokenVectors.map((v) => [v.name, v] as const))("follower: %s", (_, vector) => {
    expect(CredentialVersion.followerTokenStale(vector.cv ?? undefined, vector.known)).toBe(vector.stale)
  })

  test.each(fixture.epochWriteVectors.map((v) => [v.name, v] as const))("epoch write: %s", (_, vector) => {
    const epoch = CredentialVersion.epochFrom(new Date(vector.nowMs))
    expect(CredentialVersion.epochSeconds(epoch)).toBe(vector.epochSeconds)
    expect(CredentialVersion.formatEpoch(epoch)).toBe(vector.tokensValidAfter)
  })

  test.each(fixture.idpTokenVectors.map((v) => [v.name, v] as const))("IdP token: %s", (_, vector) => {
    expect(CredentialVersion.idpTokenStale(vector.iat ?? undefined, vector.epochSeconds)).toBe(vector.stale)
  })
})
