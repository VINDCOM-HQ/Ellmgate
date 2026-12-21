import { expect, test } from "bun:test"
import { createHash, randomBytes } from "node:crypto"
import { onboardLocalUser } from "./onboard"

test("a rate-limited password change restarts the consumed challenge and exchanges only the new code", async () => {
  const handles: string[] = []
  const attempts: string[] = []
  const challenges: string[] = []
  const reply = randomBytes(32).toString("base64url")
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const form = new URLSearchParams(await request.text())
      if (new URL(request.url).pathname === "/api/oidc/token") {
        const digest = createHash("sha256")
          .update(form.get("code_verifier") ?? "")
          .digest("base64url")
        if (digest !== challenges[1] || form.get("code") !== reply) return new Response(null, { status: 400 })
        return Response.json({ access_token: reply })
      }
      const handle = form.get("auth_session")
      if (!handle) {
        challenges.push(form.get("code_challenge") ?? "")
        const next = randomBytes(32).toString("base64url")
        handles.push(next)
        return Response.json({ error: "insufficient_authorization", auth_session: next }, { status: 400 })
      }
      attempts.push(handle)
      if (attempts.length === 1) return new Response(null, { status: 429, headers: { "Retry-After": "0" } })
      return Response.json({ authorization_code: reply })
    },
  })
  try {
    const result = await onboardLocalUser(server.url.origin, {
      email: "fixture@example.invalid",
      temporaryPassword: randomBytes(16).toString("hex"),
      password: randomBytes(16).toString("hex"),
    })
    expect(result).toBe(reply)
    expect(handles).toHaveLength(2)
    expect(attempts).toEqual(handles)
    expect(challenges[0]).not.toBe(challenges[1])
  } finally {
    server.stop(true)
  }
})
