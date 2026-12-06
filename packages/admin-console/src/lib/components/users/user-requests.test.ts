import { describe, expect, it } from "bun:test"
import { errorResponse } from "@vindcom/platform-core/http/error-body"
import { createConsoleFetch } from "#lib/console-fetch.ts"
import { UserRequests } from "./user-requests.ts"

type Sent = { readonly path: string; readonly method: string; readonly headers: Headers; readonly body: unknown }

const USER_ID = "a1000000-0000-4000-8000-000000000001"
const ADMIN_TARGET_REFUSAL =
  "Only a Global Administrator can suspend, restore, disable, enable or delete someone who can sign in to the management console."

function harness(reply: () => Response) {
  const sent: Sent[] = []
  const client = createConsoleFetch({
    fetch: async (path, init) => {
      sent.push({
        path,
        method: init.method ?? "GET",
        headers: new Headers(init.headers),
        body: typeof init.body === "string" ? JSON.parse(init.body) : null,
      })
      return reply()
    },
    csrfToken: () => "csrf-users",
    requestId: () => "0192f1c2-7a4e-7fee-9dcc-bbaa99887766",
  })
  return { send: client.fetch, sent }
}

describe("UserRequests.createLocalUser", () => {
  it("sends the email and temporary password to POST /api/v1/users with the CSRF header", async () => {
    const { send, sent } = harness(() => Response.json({ data: { id: USER_ID } }, { status: 201 }))
    const outcome = await UserRequests.createLocalUser(send, "  new.person@example.com ", "temporary-pass-1")
    expect(outcome.ok).toBe(true)
    expect(sent).toHaveLength(1)
    expect(sent[0]?.path).toBe("/api/v1/users")
    expect(sent[0]?.method).toBe("POST")
    expect(sent[0]?.body).toEqual({ email: "new.person@example.com", password: "temporary-pass-1" })
    expect(sent[0]?.headers.get("x-csrf-token")).toBe("csrf-users")
  })

  it("reports the server's password policy refusal", async () => {
    const { send } = harness(() =>
      errorResponse({ status: 400, code: "invalid_password", message: "Password must be at most 128 characters." }),
    )
    expect(await UserRequests.createLocalUser(send, "a@example.com", "x".repeat(129))).toEqual({
      ok: false,
      message: "Password must be at most 128 characters.",
    })
  })
})

describe("UserRequests.localAccountIssue", () => {
  it("enforces the 12 to 128 character temporary password rule before anything is sent", () => {
    expect(UserRequests.localAccountIssue("a@example.com", "x".repeat(11))).toBe(
      "Temporary password must be at least 12 characters.",
    )
    expect(UserRequests.localAccountIssue("a@example.com", "x".repeat(129))).toBe(
      "Temporary password must be at most 128 characters.",
    )
    expect(UserRequests.localAccountIssue("a@example.com", "x".repeat(12))).toBeNull()
    expect(UserRequests.localAccountIssue("a@example.com", "x".repeat(128))).toBeNull()
    const astral = Array.from({ length: 128 }, (_, index) => String.fromCodePoint(0x1f400 + index)).join("")
    expect(UserRequests.localAccountIssue("a@example.com", astral)).toBeNull()
    expect(UserRequests.localAccountIssue("not-an-email", "x".repeat(12))).toBe("Enter a valid email address.")
  })
})

describe("UserRequests.setEnabled", () => {
  it("disables a user with PATCH /api/v1/users/{id} and body {enabled:false}", async () => {
    const { send, sent } = harness(() =>
      Response.json({ data: { id: USER_ID, enabled: false, updatedAt: "2026-11-28T00:00:00.000Z" } }),
    )
    const outcome = await UserRequests.setEnabled(send, USER_ID, false)
    expect(sent[0]?.path).toBe(`/api/v1/users/${USER_ID}`)
    expect(sent[0]?.method).toBe("PATCH")
    expect(sent[0]?.body).toEqual({ enabled: false })
    expect(sent[0]?.headers.get("x-csrf-token")).toBe("csrf-users")
    expect(outcome.ok && UserRequests.enabledChangeOf(outcome.body, false)).toEqual({
      enabled: false,
      updatedAt: "2026-11-28T00:00:00.000Z",
    })
  })

  it("shows the server's admin_user_change_forbidden refusal when disabling someone with console access", async () => {
    const { send } = harness(() =>
      errorResponse({ status: 403, code: "admin_user_change_forbidden", message: ADMIN_TARGET_REFUSAL }),
    )
    expect(await UserRequests.setEnabled(send, USER_ID, false)).toEqual({ ok: false, message: ADMIN_TARGET_REFUSAL })
  })
})

describe("UserRequests.remove", () => {
  it("shows the server's admin_user_change_forbidden refusal when deleting someone with console access", async () => {
    const { send, sent } = harness(() =>
      errorResponse({ status: 403, code: "admin_user_change_forbidden", message: ADMIN_TARGET_REFUSAL }),
    )
    expect(await UserRequests.remove(send, USER_ID)).toEqual({ ok: false, message: ADMIN_TARGET_REFUSAL })
    expect(sent[0]?.method).toBe("DELETE")
    expect(sent[0]?.path).toBe(`/api/v1/users/${USER_ID}`)
  })

  it("falls back to a plain failure when the refusal body is unreadable", async () => {
    const { send } = harness(() => new Response("", { status: 500 }))
    expect(await UserRequests.remove(send, USER_ID)).toEqual({ ok: false, message: "Delete failed" })
  })
})

describe("UserRequests.assignPrimaryDepartment", () => {
  it("sends PATCH /api/v1/users/{id}/departments with the chosen department", async () => {
    const departmentId = "d1000000-0000-4000-8000-000000000001"
    const { send, sent } = harness(() => Response.json({ data: { departmentId } }))
    const outcome = await UserRequests.assignPrimaryDepartment(send, USER_ID, departmentId)
    expect(outcome.ok).toBe(true)
    expect(sent[0]?.path).toBe(`/api/v1/users/${USER_ID}/departments`)
    expect(sent[0]?.method).toBe("PATCH")
    expect(sent[0]?.body).toEqual({ departmentId })
    expect(sent[0]?.headers.get("x-csrf-token")).toBe("csrf-users")
  })
})
