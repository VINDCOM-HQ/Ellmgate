import { describe, expect, it } from "bun:test"
import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import { bearerHashOf } from "./bearer-hash"

const TOKEN = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.c2lnbmF0dXJl"

function presenting(authorization: string | null): Request {
  const headers = new Headers()
  if (authorization !== null) headers.set("authorization", authorization)
  return new Request("http://localhost/api/v1/device/heartbeats", { method: "POST", headers })
}

describe("bearerHashOf", () => {
  it("hashes the token whatever the case of the scheme", async () => {
    const expected = await UserKeyProtocol.ath(TOKEN)
    for (const scheme of ["Bearer", "bearer", "BEARER", "bEaReR"]) {
      expect(await bearerHashOf(presenting(`${scheme} ${TOKEN}`))).toBe(expected)
    }
  })

  it("hashes the token when extra whitespace surrounds it", async () => {
    const expected = await UserKeyProtocol.ath(TOKEN)
    expect(await bearerHashOf(presenting(`bearer \t ${TOKEN}  `))).toBe(expected)
  })

  it("returns null without a bearer", async () => {
    expect(await bearerHashOf(presenting(null))).toBeNull()
    expect(await bearerHashOf(presenting(`Basic ${TOKEN}`))).toBeNull()
    expect(await bearerHashOf(presenting("Bearer"))).toBeNull()
  })
})
