import { afterEach, describe, expect, it } from "bun:test"
import { ChallengeCors } from "./challenge-cors"

const ORIGINAL = process.env.ADDITIONAL_CORS_ORIGINS

afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.ADDITIONAL_CORS_ORIGINS
  else process.env.ADDITIONAL_CORS_ORIGINS = ORIGINAL
})

function from(origin: string | null): Request {
  return new Request("https://console.test/api/oidc/authorize-challenge", {
    method: "POST",
    headers: origin === null ? {} : { Origin: origin },
  })
}

describe("ChallengeCors", () => {
  it("applies only to the challenge and revocation endpoints", () => {
    expect(ChallengeCors.applies("/api/oidc/authorize-challenge")).toBe(true)
    expect(ChallengeCors.applies("/api/oidc/revoke")).toBe(true)
    expect(ChallengeCors.applies("/api/oidc/token")).toBe(false)
  })

  it("allows a configured WebUI origin, without credentials and never as a wildcard", () => {
    process.env.ADDITIONAL_CORS_ORIGINS = "https://webui.example.com"
    const headers = ChallengeCors.headers(from("https://webui.example.com"))
    expect(headers["Access-Control-Allow-Origin"]).toBe("https://webui.example.com")
    expect(headers).not.toHaveProperty("Access-Control-Allow-Credentials")
    expect(headers["Access-Control-Expose-Headers"]).toBe("Retry-After")
    expect(headers.Vary).toBe("Origin")
  })

  it("refuses a foreign, opaque, native or missing origin", () => {
    process.env.ADDITIONAL_CORS_ORIGINS = "https://webui.example.com"
    for (const origin of ["https://evil.example.com", "null", "tauri://localhost", "not a url", null]) {
      expect(ChallengeCors.allowedOrigin(from(origin)), String(origin)).toBeNull()
      expect(ChallengeCors.headers(from(origin))).not.toHaveProperty("Access-Control-Allow-Origin")
    }
  })
})
