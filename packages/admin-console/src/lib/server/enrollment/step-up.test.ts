import { describe, expect, test } from "bun:test"
import {
  evaluateOwnerStepUp,
  evaluateRevokeAllStepUp,
  sessionAuthTime,
  sessionCreatedAtSeconds,
  STEP_UP_MAX_AGE_SECONDS,
  type StepUpInput,
} from "./step-up"

const NOW = 1_800_000_000

function input(overrides: Partial<StepUpInput> = {}): StepUpInput {
  return {
    isOwner: true,
    hasSession: true,
    authSource: "local",
    passwordProvided: true,
    passwordValid: true,
    authTimeSeconds: null,
    sessionCreatedAtSeconds: null,
    nowSeconds: NOW,
    ...overrides,
  }
}

function jwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")
  return `${encode({ alg: "none" })}.${encode(payload)}.sig`
}

describe("evaluateRevokeAllStepUp", () => {
  test("a local owner who re-enters the right password passes", () => {
    expect(evaluateRevokeAllStepUp(input())).toBeNull()
  })

  test("a local owner must enter a password and it must be right", () => {
    expect(evaluateRevokeAllStepUp(input({ passwordProvided: false }))?.code).toBe("password_required")
    expect(evaluateRevokeAllStepUp(input({ passwordValid: false }))).toMatchObject({
      status: 403,
      code: "reauthentication_failed",
    })
  })

  test("an administrator who is not the owner is refused", () => {
    expect(evaluateRevokeAllStepUp(input({ isOwner: false }))).toMatchObject({ status: 403, code: "owner_required" })
  })

  test("a bearer-token caller without an interactive session is refused", () => {
    expect(evaluateRevokeAllStepUp(input({ hasSession: false }))?.code).toBe("session_required")
  })

  test("an SSO owner needs an identity provider sign-in within five minutes", () => {
    const sso = { authSource: "oidc", passwordProvided: false, passwordValid: false }
    expect(evaluateRevokeAllStepUp(input({ ...sso, authTimeSeconds: NOW - 60 }))).toBeNull()
    expect(evaluateRevokeAllStepUp(input({ ...sso, authTimeSeconds: NOW - STEP_UP_MAX_AGE_SECONDS }))).toBeNull()
    expect(evaluateRevokeAllStepUp(input({ ...sso, authTimeSeconds: NOW - STEP_UP_MAX_AGE_SECONDS - 1 }))?.code).toBe(
      "recent_sign_in_required",
    )
    expect(evaluateRevokeAllStepUp(input({ ...sso, authTimeSeconds: null }))?.code).toBe("recent_sign_in_required")
    expect(evaluateRevokeAllStepUp(input({ ...sso, authTimeSeconds: NOW + 3600 }))?.code).toBe(
      "recent_sign_in_required",
    )
  })

  test("a password does not stand in for SSO re-authentication", () => {
    expect(evaluateRevokeAllStepUp(input({ authSource: "oidc", authTimeSeconds: NOW - 3600 }))?.code).toBe(
      "recent_sign_in_required",
    )
  })
})

describe("sessionAuthTime", () => {
  test("reads an integer auth_time claim", () => {
    expect(sessionAuthTime(jwt({ auth_time: NOW }))).toBe(NOW)
  })

  test("ignores missing, malformed and non-integer claims", () => {
    expect(sessionAuthTime(undefined)).toBeNull()
    expect(sessionAuthTime("not-a-jwt")).toBeNull()
    expect(sessionAuthTime(jwt({ auth_time: "1800000000" }))).toBeNull()
    expect(sessionAuthTime(jwt({ auth_time: 1.5 }))).toBeNull()
    expect(sessionAuthTime(jwt({}))).toBeNull()
  })
})

describe("evaluateOwnerStepUp", () => {
  const wording = {
    session: "Changing this needs an interactive session",
    owner: "Only the owner can change this",
    password: "Enter your password to change this",
  }

  test("uses the caller's wording and the same rules as revoke-all", () => {
    expect(evaluateOwnerStepUp(input({ hasSession: false }), wording)?.message).toBe(wording.session)
    expect(evaluateOwnerStepUp(input({ isOwner: false }), wording)?.message).toBe(wording.owner)
    expect(evaluateOwnerStepUp(input({ passwordProvided: false }), wording)?.message).toBe(wording.password)
    expect(evaluateOwnerStepUp(input(), wording)).toBeNull()
    expect(evaluateOwnerStepUp(input({ authSource: "sso", authTimeSeconds: NOW - 600 }), wording)?.code).toBe(
      "recent_sign_in_required",
    )
  })
})

describe("owner step-up when the identity provider omits auth_time", () => {
  const sso = { authSource: "sso", passwordProvided: false, passwordValid: false }

  test("a console session created by a sign-in within five minutes passes", () => {
    expect(evaluateRevokeAllStepUp(input({ ...sso, sessionCreatedAtSeconds: NOW - 60 }))).toBeNull()
    expect(
      evaluateRevokeAllStepUp(input({ ...sso, sessionCreatedAtSeconds: NOW - STEP_UP_MAX_AGE_SECONDS })),
    ).toBeNull()
  })

  test("an older console session must sign in again", () => {
    expect(
      evaluateRevokeAllStepUp(input({ ...sso, sessionCreatedAtSeconds: NOW - STEP_UP_MAX_AGE_SECONDS - 1 }))?.code,
    ).toBe("recent_sign_in_required")
    expect(evaluateRevokeAllStepUp(input({ ...sso, sessionCreatedAtSeconds: NOW + 3600 }))?.code).toBe(
      "recent_sign_in_required",
    )
  })

  test("a stale auth_time is never rescued by a fresh console session", () => {
    expect(
      evaluateRevokeAllStepUp(input({ ...sso, authTimeSeconds: NOW - 3600, sessionCreatedAtSeconds: NOW - 10 }))?.code,
    ).toBe("recent_sign_in_required")
  })

  test("a fresh auth_time passes even on an old console session", () => {
    expect(
      evaluateRevokeAllStepUp(input({ ...sso, authTimeSeconds: NOW - 10, sessionCreatedAtSeconds: NOW - 3600 })),
    ).toBeNull()
  })

  test("the session fallback never replaces the local password", () => {
    expect(evaluateRevokeAllStepUp(input({ passwordProvided: false, sessionCreatedAtSeconds: NOW }))?.code).toBe(
      "password_required",
    )
  })
})

describe("sessionCreatedAtSeconds", () => {
  test("converts the server-side session start to whole seconds", () => {
    expect(sessionCreatedAtSeconds({ createdAt: NOW * 1000 + 999 })).toBe(NOW)
  })

  test("no session or an invalid start yields nothing", () => {
    expect(sessionCreatedAtSeconds(null)).toBeNull()
    expect(sessionCreatedAtSeconds(undefined)).toBeNull()
    expect(sessionCreatedAtSeconds({ createdAt: Number.NaN })).toBeNull()
    expect(sessionCreatedAtSeconds({ createdAt: 0 })).toBeNull()
  })
})
