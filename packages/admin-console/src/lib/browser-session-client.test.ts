import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test"
import { BrowserSessionClient } from "./browser-session-client"
import { ConsoleApiError } from "./console-fetch"
import { ConsoleAccessRefusal } from "./console-access-refusal"
import { errorEnvelope } from "@vindcom/platform-core/http/error-body"
import { ConsoleCookieNames } from "./console-cookie-names"

type Sent = { readonly path: string; readonly method: string; readonly body: unknown }

const sent: Sent[] = []
let reply: () => Response = () => Response.json({ data: {} })
const originalDocument = globalThis.document

beforeEach(() => {
  sent.length = 0
  Object.defineProperty(globalThis, "document", { value: { cookie: "__csrf=token" }, configurable: true })
  spyOn(globalThis, "fetch").mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
    sent.push({
      path: String(input),
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
    })
    return reply()
  })
})

afterEach(() => {
  Object.defineProperty(globalThis, "document", { value: originalDocument, configurable: true })
})

describe("BrowserSessionClient", () => {
  it("signs in with the password grant and reads the house envelope", async () => {
    reply = () => Response.json({ data: { passwordChangeRequired: true } }, { status: 201 })
    const result = await BrowserSessionClient.signInWithPassword({ email: "a@example.com", password: "pw" })
    expect(result).toEqual({ passwordChangeRequired: true })
    expect(sent).toEqual([
      {
        path: "/api/v1/browser-sessions",
        method: "POST",
        body: { grant: "password", email: "a@example.com", password: "pw" },
      },
    ])
  })

  it("exchanges the authorization code with the authorization_code grant", async () => {
    reply = () => Response.json({ data: { passwordChangeRequired: false } }, { status: 201 })
    await BrowserSessionClient.signInWithCode({ code: "c", codeVerifier: "v", nonce: "n" })
    expect(sent[0]).toEqual({
      path: "/api/v1/browser-sessions",
      method: "POST",
      body: { grant: "authorization_code", code: "c", codeVerifier: "v", nonce: "n" },
    })
  })

  it("changes the password with PUT on the caller's own password resource", async () => {
    reply = () => Response.json({ data: { reauthenticationRequired: true } })
    await BrowserSessionClient.changePassword("new-password-value")
    expect(sent[0]).toEqual({ path: "/api/v1/me/password", method: "PUT", body: { newPassword: "new-password-value" } })
  })

  it("sends the CSRF header from the session cookie on the change password PUT to /api/v1/me/password", async () => {
    const headers: Headers[] = []
    const capture = async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      headers.push(new Headers(init?.headers))
      return Response.json({ data: { reauthenticationRequired: true } })
    }
    spyOn(globalThis, "fetch").mockImplementation(Object.assign(capture, { preconnect: globalThis.fetch.preconnect }))
    Object.defineProperty(globalThis, "document", {
      value: { cookie: `${ConsoleCookieNames.csrf(false)}=csrf-change-password` },
      configurable: true,
    })
    await BrowserSessionClient.changePassword("another-new-password")
    expect(headers).toHaveLength(1)
    expect(headers[0]?.get("x-csrf-token")).toBe("csrf-change-password")
    expect(headers[0]?.get("content-type")).toBe("application/json")
  })

  it("completes first-run setup and returns the recovery outcome", async () => {
    reply = () => Response.json({ data: { recovery: null, recoveryPending: true } })
    const result = await BrowserSessionClient.completeSetup({ email: "o@example.com", password: "p", setupCode: "s" })
    expect(result).toEqual({ recovery: null, recoveryPending: true })
    expect(sent[0]?.path).toBe("/api/v1/setup")
  })

  it("surfaces the console's refusal message", async () => {
    reply = () =>
      Response.json(
        { error: { code: "unauthorized", message: "Invalid credentials", status: 401, requestId: null } },
        { status: 401 },
      )
    const failure = await BrowserSessionClient.signInWithPassword({ email: "a@example.com", password: "x" }).catch(
      (error: unknown) => error,
    )
    expect(failure).toBeInstanceOf(ConsoleApiError)
    expect((failure as ConsoleApiError).status).toBe(401)
  })

  it("shows the same generic refusal for a wrong user or password and for a locked account", async () => {
    const wrongUser = errorEnvelope({ status: 401, message: "Invalid credentials" })
    const lockedAccount = errorEnvelope({ status: 401, message: "Invalid credentials" })
    const shown: string[] = []
    for (const refusal of [wrongUser, lockedAccount]) {
      reply = () => Response.json(refusal, { status: 401 })
      const failure = await BrowserSessionClient.signInWithPassword({ email: "a@example.com", password: "x" }).catch(
        (error: unknown) => error,
      )
      expect(ConsoleAccessRefusal.matches(failure)).toBe(false)
      shown.push(BrowserSessionClient.failureMessage(failure, BrowserSessionClient.SIGN_IN_FAILED))
    }
    expect(shown).toEqual(["Invalid credentials", "Invalid credentials"])
    expect(BrowserSessionClient.failureMessage(new TypeError("offline"), BrowserSessionClient.SIGN_IN_FAILED)).toBe(
      "Sign-in failed. Please try again.",
    )
  })

  it("sends the one-time setup code as setupCode on POST /api/v1/setup and shows the 401 refusal", async () => {
    reply = () => Response.json(errorEnvelope({ status: 401, message: "Invalid setup code." }), { status: 401 })
    const failure = await BrowserSessionClient.completeSetup({
      email: "owner@example.com",
      password: "long-enough-password",
      setupCode: "ABCD-EFGH-IJKL-MNOP",
    }).catch((error: unknown) => error)
    expect(sent).toEqual([
      {
        path: "/api/v1/setup",
        method: "POST",
        body: { email: "owner@example.com", password: "long-enough-password", setupCode: "ABCD-EFGH-IJKL-MNOP" },
      },
    ])
    expect((failure as ConsoleApiError).status).toBe(401)
    expect(BrowserSessionClient.failureMessage(failure, BrowserSessionClient.SETUP_FAILED)).toBe("Invalid setup code.")
  })

  it("returns the recovery key sheet that setup issues", async () => {
    const sheet = {
      type: "ellmgate-recovery-key",
      v: 1,
      deploymentId: "deployment-1",
      kid: "rk-1",
      publicKey: "public-key-value",
      privateKey: "private-key-value",
      createdAt: "2026-11-28T00:00:00.000Z",
      checksum: "checksum-value",
    }
    reply = () => Response.json({ data: { recovery: sheet, recoveryPending: false } })
    const result = await BrowserSessionClient.completeSetup({ email: "o@example.com", password: "p", setupCode: "s" })
    expect(result).toEqual({ recovery: sheet, recoveryPending: false })
  })

  it.each([
    [
      "the compromised-password screen",
      "This password is too common or is on a list of compromised passwords. Choose a different password.",
    ],
    ["the 12 to 128 character rule", "Password must be at most 128 characters."],
    ["the PCI letter and digit rule", "Passwords must contain at least one letter and one digit."],
  ])("shows the server's refusal from %s on the setup and password change forms", async (_rule, message) => {
    reply = () => Response.json(errorEnvelope({ status: 400, message }), { status: 400 })
    const setup = await BrowserSessionClient.completeSetup({
      email: "o@example.com",
      password: "p",
      setupCode: "s",
    }).catch((error: unknown) => error)
    expect(BrowserSessionClient.failureMessage(setup, BrowserSessionClient.SETUP_FAILED)).toBe(message)
    const change = await BrowserSessionClient.changePassword("new-password-value").catch((error: unknown) => error)
    expect(BrowserSessionClient.failureMessage(change, BrowserSessionClient.PASSWORD_CHANGE_FAILED)).toBe(message)
  })
})
