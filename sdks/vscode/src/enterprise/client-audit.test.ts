import { describe, expect, it } from "bun:test"
import type { AgentConnection } from "../panel/agent-server"
import { ClientAudit } from "./client-audit"

const CONNECTION: AgentConnection = { baseUrl: "http://127.0.0.1:4096", authHeader: "Basic x", directory: "" }
const NOW = new Date("2026-12-05T01:02:03.000Z")

function recordingSend(statuses: readonly (number | null)[]): {
  readonly sent: ClientAudit.Batch[]
  readonly send: ClientAudit.Send
} {
  const sent: ClientAudit.Batch[] = []
  const replies = [...statuses]
  return {
    sent,
    send: async (_connection, batch) => {
      sent.push(batch)
      return replies.length > 0 ? (replies.shift() ?? null) : 202
    },
  }
}

const noWait: ClientAudit.Wait = async () => {}

describe("ClientAudit.event", () => {
  it("keeps a closed reason code and drops free text", () => {
    expect(ClientAudit.event("login_failure", "loopback_ports_busy", NOW)).toEqual({
      kind: "login_failure",
      occurredAt: "2026-12-05T01:02:03.000Z",
      reason: "loopback_ports_busy",
    })
    expect(ClientAudit.event("login_failure", "Sign-in failed for someone@example.test", NOW)).toEqual({
      kind: "login_failure",
      occurredAt: "2026-12-05T01:02:03.000Z",
    })
  })
})

describe("ClientAudit.classify", () => {
  it("treats only 202 as delivered and drops client errors", () => {
    expect(ClientAudit.classify(202)).toBe("delivered")
    expect(ClientAudit.classify(null)).toBe("retry")
    expect(ClientAudit.classify(429)).toBe("retry")
    expect(ClientAudit.classify(503)).toBe("retry")
    expect(ClientAudit.classify(400)).toBe("refused")
    expect(ClientAudit.classify(401)).toBe("refused")
  })

  it("backs off and caps the retry delay", () => {
    expect(ClientAudit.retryDelay(1)).toBe(2_000)
    expect(ClientAudit.retryDelay(3)).toBe(8_000)
    expect(ClientAudit.retryDelay(30)).toBe(60_000)
  })
})

describe("ClientAudit.Outbox", () => {
  it("holds events until the engine connection is bound, then sends them oldest first", async () => {
    const { sent, send } = recordingSend([])
    const outbox = new ClientAudit.Outbox(send, noWait)
    outbox.record("login_failure", "cancelled", NOW)
    outbox.record("login_success", undefined, NOW)
    expect(sent).toEqual([])
    expect(outbox.pending().map((event) => event.kind)).toEqual(["login_failure", "login_success"])
    outbox.bind(async () => CONNECTION)
    await outbox.flush()
    expect(sent.map((batch) => batch.events.map((event) => event.kind))).toEqual([["login_failure", "login_success"]])
    expect(outbox.pending()).toEqual([])
  })

  it("retries an unreachable engine and gives up after the last attempt", async () => {
    const { sent, send } = recordingSend([null, null, null, null, null, null])
    const outbox = new ClientAudit.Outbox(send, noWait)
    outbox.bind(async () => CONNECTION)
    outbox.record("logout", "signed_out", NOW)
    await outbox.flush()
    expect(sent).toHaveLength(ClientAudit.MAX_ATTEMPTS)
  })

  it("sends at most twenty events per request and keeps at most the newest queued events", async () => {
    const { sent, send } = recordingSend([])
    const outbox = new ClientAudit.Outbox(send, noWait)
    for (let index = 0; index < ClientAudit.MAX_QUEUED + 5; index++)
      outbox.record("token_refresh_failure", undefined, NOW)
    expect(outbox.pending()).toHaveLength(ClientAudit.MAX_QUEUED)
    outbox.bind(async () => CONNECTION)
    await outbox.flush()
    expect(sent.every((batch) => batch.events.length <= ClientAudit.MAX_BATCH)).toBe(true)
    expect(sent.reduce((total, batch) => total + batch.events.length, 0)).toBe(ClientAudit.MAX_QUEUED)
  })

  it("drops a batch the engine refuses instead of retrying it", async () => {
    const { sent, send } = recordingSend([400])
    const outbox = new ClientAudit.Outbox(send, noWait)
    outbox.bind(async () => CONNECTION)
    outbox.record("login_success", undefined, NOW)
    await outbox.flush()
    expect(sent).toHaveLength(1)
  })
})
