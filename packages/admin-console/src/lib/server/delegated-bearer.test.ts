import { describe, expect, test } from "bun:test"
import { claimsDelegation } from "./delegated-bearer"

const ISSUER = "https://console.example.com"
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")

describe("claimsDelegation", () => {
  test("routes only the bot client from the console issuer", () => {
    const issuer = () => ISSUER
    expect(claimsDelegation("x.y", issuer)).toBe(false)
    expect(claimsDelegation(`a.${b64({ azp: "ellmgate-bot-host", iss: ISSUER })}.c`, issuer)).toBe(true)
    expect(claimsDelegation(`a.${b64({ azp: "ellmgate-bot-host", iss: "https://login.example" })}.c`, issuer)).toBe(
      false,
    )
    expect(claimsDelegation(`a.${b64({ azp: "x", act: {}, iss: ISSUER })}.c`, issuer)).toBe(false)
    expect(claimsDelegation(`a.${b64({ aud: ["ellmgate-console-agent"], iss: ISSUER })}.c`, issuer)).toBe(false)
    expect(claimsDelegation(`a.${b64({ azp: "ellmgate-bot-host", iss: ISSUER })}.c`, () => null)).toBe(false)
  })
})
