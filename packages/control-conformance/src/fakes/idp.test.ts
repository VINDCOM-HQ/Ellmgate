import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test"
import { createPublicKey, verify, type JsonWebKey } from "node:crypto"
import { z } from "zod"
import { CONTROL_HEADER } from "../upstream/server"
import { FakeIdp, FakeIdpScript, discoveryDocument, pkceChallenge, tokenClaims } from "./idp"
import { IDP_REDIRECT_URI, signInThroughIdp } from "./idp-client"

const CONTROL_TOKEN = "c".repeat(48)
const idp = new FakeIdp({ port: 0, controlToken: CONTROL_TOKEN, tls: null })

function decode(token: string): { header: Record<string, unknown>; claims: Record<string, unknown> } {
  const [header = "", payload = ""] = token.split(".")
  return {
    header: JSON.parse(Buffer.from(header, "base64url").toString("utf8")),
    claims: JSON.parse(Buffer.from(payload, "base64url").toString("utf8")),
  }
}

async function control(path: string, body?: unknown, token = CONTROL_TOKEN): Promise<Response> {
  return fetch(`${idp.issuer}/__control/${path}`, {
    method: body === undefined && path === "journal" ? "GET" : "POST",
    headers: { [CONTROL_HEADER]: token, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

const SCRIPT = {
  users: {
    assured: { sub: "idp-user-assured", email: "assured@idp.invalid", groups: ["Engineering"] },
    unassured: { sub: "idp-user-unassured", email: "unassured@idp.invalid", omitAuthTime: true },
  },
}

beforeAll(() => idp.start())
afterAll(() => idp.stop())
beforeEach(async () => {
  expect((await control("reset", {})).status).toBe(204)
  expect((await control("script", SCRIPT)).status).toBe(204)
})

describe("fake identity provider", () => {
  it("publishes a discovery document whose issuer and endpoints are its own address", async () => {
    const text = await (await fetch(`${idp.issuer}/.well-known/openid-configuration`)).text()
    expect(text).toBe(JSON.stringify(discoveryDocument(idp.issuer)))
    const document = z
      .object({ jwks_uri: z.string(), code_challenge_methods_supported: z.array(z.string()) })
      .parse(JSON.parse(text))
    expect(document.jwks_uri).toBe(`${idp.issuer}/jwks`)
    expect(document.code_challenge_methods_supported).toEqual(["S256"])
  })

  it("serves a scripted issuer path as an identity provider of its own, so a case gets an issuer no earlier case saw", async () => {
    expect((await control("script", { ...SCRIPT, issuerPath: "/case-issuer-1" })).status).toBe(204)
    const scoped = `${idp.issuer}/case-issuer-1`
    const document = z
      .object({ issuer: z.string(), jwks_uri: z.string() })
      .parse(await (await fetch(`${scoped}/.well-known/openid-configuration`)).json())
    expect(document.issuer).toBe(scoped)
    expect(document.jwks_uri).toBe(`${scoped}/jwks`)
    expect((await fetch(document.jwks_uri)).status).toBe(200)
    const tokens = await signInThroughIdp({ issuer: idp.issuer, user: "assured", clientId: "conformance-agent" })
    expect(decode(tokens.accessToken).claims.iss).toBe(scoped)
    const root = z
      .object({ issuer: z.string() })
      .parse(await (await fetch(`${idp.issuer}/.well-known/openid-configuration`)).json())
    expect(root.issuer).toBe(idp.issuer)
  })

  it("refuses an issuer path that is not one lowercase segment", async () => {
    for (const issuerPath of ["case", "/a/b", "/UPPER", `/${"a".repeat(65)}`]) {
      expect((await control("script", { ...SCRIPT, issuerPath })).status).toBe(400)
    }
  })

  it("signs tokens with the key it publishes, for the scripted user, with auth_time", async () => {
    const tokens = await signInThroughIdp({ issuer: idp.issuer, user: "assured", clientId: "conformance-agent" })
    const { header, claims } = decode(tokens.accessToken)
    const jwks = (await (await fetch(`${idp.issuer}/jwks`)).json()) as { keys: JsonWebKey[] }
    const jwk = jwks.keys.find((key) => (key as { kid?: string }).kid === header.kid)
    expect(jwk).toBeDefined()
    const [h = "", p = "", s = ""] = tokens.accessToken.split(".")
    const key = createPublicKey({ key: jwk as JsonWebKey, format: "jwk" })
    expect(verify("sha256", Buffer.from(`${h}.${p}`), key, Buffer.from(s, "base64url"))).toBe(true)
    expect(header.alg).toBe("RS256")
    expect(claims).toMatchObject({
      iss: idp.issuer,
      sub: "idp-user-assured",
      aud: "conformance-agent",
      email: "assured@idp.invalid",
      groups: ["Engineering"],
    })
    expect(typeof claims.auth_time).toBe("number")
    expect(tokens.idToken).toBe(tokens.accessToken)
  })

  it("issues a token for the requested resource, keeping the client as azp", async () => {
    const tokens = await signInThroughIdp({
      issuer: idp.issuer,
      user: "assured",
      clientId: "conformance-webui",
      audience: "conformance-api",
    })
    expect(decode(tokens.accessToken).claims).toMatchObject({ aud: "conformance-api", azp: "conformance-webui" })
  })

  it("leaves auth_time out for a user scripted without it and journals each issue", async () => {
    const tokens = await signInThroughIdp({ issuer: idp.issuer, user: "unassured", clientId: "conformance-webui" })
    expect(decode(tokens.accessToken).claims.auth_time).toBeUndefined()
    const journal = FakeIdpScript.Journal.parse(await (await control("journal")).json())
    expect(journal.entries).toEqual([
      { user: "unassured", clientId: "conformance-webui", authTime: false, grant: "authorization_code" },
    ])
  })

  it("refuses a user the script does not name and a code exchanged with the wrong verifier or twice", async () => {
    await expect(signInThroughIdp({ issuer: idp.issuer, user: "stranger", clientId: "c" })).rejects.toThrow("403")
    const authorize = new URL(`${idp.issuer}/authorize`)
    const challenge = pkceChallenge("v".repeat(43))
    const query = {
      client_id: "c",
      redirect_uri: IDP_REDIRECT_URI,
      response_type: "code",
      scope: "openid",
      code_challenge: challenge,
      code_challenge_method: "S256",
      login_hint: "assured",
    }
    for (const [name, value] of Object.entries(query)) authorize.searchParams.set(name, value)
    const redirected = await fetch(authorize, { redirect: "manual" })
    const code = new URL(redirected.headers.get("location") ?? "").searchParams.get("code") ?? ""
    const exchange = (verifier: string) =>
      fetch(`${idp.issuer}/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          code_verifier: verifier,
          client_id: "c",
          redirect_uri: IDP_REDIRECT_URI,
        }).toString(),
      })
    expect((await exchange("w".repeat(43))).status).toBe(400)
    expect((await exchange("v".repeat(43))).status).toBe(400)
  })

  it("renews with a single-use refresh token and keeps the original auth_time", async () => {
    const first = await signInThroughIdp({ issuer: idp.issuer, user: "assured", clientId: "c" })
    const refresh = (token: string) =>
      fetch(`${idp.issuer}/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: token, client_id: "c" }).toString(),
      })
    const renewed = await refresh(first.refreshToken)
    expect(renewed.status).toBe(200)
    const body = (await renewed.json()) as { access_token: string }
    expect(decode(body.access_token).claims.auth_time).toBe(decode(first.accessToken).claims.auth_time)
    expect((await refresh(first.refreshToken)).status).toBe(400)
  })

  it("answers control calls only with the control token and only loopback hosts of its own port", async () => {
    expect((await control("reset", {}, "x".repeat(48))).status).toBe(401)
    expect((await control("script", { users: { "Bad Name": SCRIPT.users.assured } })).status).toBe(400)
    const misdirected = await idp.handle(new Request(`http://evil.example/jwks`, { headers: { host: "evil.example" } }))
    expect(misdirected.status).toBe(421)
  })

  it("builds claims without auth_time only when the user asks for it", () => {
    const user = FakeIdpScript.User.parse({ sub: "s", email: "s@idp.invalid" })
    const base = { issuer: "http://127.0.0.1:1", clientId: "c", authTime: 10, nowSeconds: 20, nonce: null }
    expect(tokenClaims({ ...base, user }).auth_time).toBe(10)
    expect(tokenClaims({ ...base, user: { ...user, omitAuthTime: true } }).auth_time).toBeUndefined()
    expect(tokenClaims({ ...base, user, nonce: "n" }).nonce).toBe("n")
  })

  it("adds scripted extra claims and refuses to script a registered one", () => {
    const user = FakeIdpScript.User.parse({
      sub: "s",
      email: "s@idp.invalid",
      claims: { oid: "6c1b0b2e-0000-4000-8000-000000000001", roles: ["a", "b"] },
    })
    const base = { issuer: "http://127.0.0.1:1", clientId: "c", authTime: 10, nowSeconds: 20, nonce: null }
    expect(tokenClaims({ ...base, user })).toMatchObject({
      oid: "6c1b0b2e-0000-4000-8000-000000000001",
      roles: ["a", "b"],
    })
    expect(FakeIdpScript.User.safeParse({ sub: "s", email: "s@idp.invalid", claims: { aud: "x" } }).success).toBe(false)
    expect(FakeIdpScript.User.safeParse({ sub: "s", email: "s@idp.invalid", claims: { sub: "x" } }).success).toBe(false)
  })
})

describe("fake identity provider script", () => {
  it("accepts a placeholder in the email's local part so each run can sign a new person in", () => {
    expect(
      FakeIdpScript.User.safeParse({ sub: "cc-{{synthetic:canary#a}}", email: "a-{{synthetic:canary#a}}@idp.invalid" })
        .success,
    ).toBe(true)
    expect(FakeIdpScript.User.safeParse({ sub: "s", email: "{{synthetic:canary}}" }).success).toBe(false)
    expect(FakeIdpScript.User.safeParse({ sub: "s", email: "not an email" }).success).toBe(false)
  })
})
