import { describe, expect, it } from "bun:test"
import type { SessionData } from "./session-store"
import { sessionAuthContext } from "./session-auth-context"

function session(idpType: string): SessionData {
  return {
    id: "session-id",
    csrfToken: "csrf",
    tenantId: "a0000000-0000-4000-8000-000000000001",
    userId: "subject-1",
    email: "person@example.test",
    displayName: "Person",
    groups: ["role-1"],
    directoryId: "directory",
    idpType,
    idpToken: "",
    idpTokenExp: 0,
    refreshToken: null,
    createdAt: 0,
    lastActivityAt: 0,
    idleTimeoutMs: 1,
    absoluteTimeoutMs: 1,
    createdFromIp: "127.0.0.1",
  }
}

describe("sessionAuthContext", () => {
  it("names the subject space of the session's identity provider so caller lookups can resolve the person", () => {
    expect(sessionAuthContext(session("entra")).subjectSpace).toBe("entra")
    expect(sessionAuthContext(session("oidc")).subjectSpace).toBe("idp")
    expect(sessionAuthContext(session("local")).subjectSpace).toBe("idp")
  })

  it("carries the session's tenant, subject, email, roles and the session itself", () => {
    const current = session("okta")
    expect(sessionAuthContext(current)).toEqual({
      tenantId: current.tenantId,
      userId: "subject-1",
      subjectSpace: "idp",
      email: "person@example.test",
      roles: ["role-1"],
      session: current,
    })
  })
})
