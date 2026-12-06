import { admin, CONTEXT, gateway, psql, record, sleep } from "./lib"
import { newGatewaySession } from "./wire"

const ACTION = "gateway.session_retention.purge"

type AuditEntry = {
  action?: string
  actorId?: string
  details?: Record<string, unknown>
  createdAt?: string
  ipAddress?: string
}

async function auditEntries(): Promise<AuditEntry[]> {
  const reply = await admin("GET", "/api/v1/audit-trail?limit=200")
  const body = reply.json as { data?: unknown } | null
  const data = body?.data
  if (Array.isArray(data)) return data as AuditEntry[]
  const nested =
    data && typeof data === "object" ? Object.values(data).find((value) => Array.isArray(value)) : undefined
  return (nested as AuditEntry[] | undefined) ?? []
}

async function confirmationChecks(): Promise<void> {
  const since = await psql(CONTEXT.admin_db_url, "select now()::text")
  const refused = await admin("PUT", "/api/v1/memory", { gatewaySessionRetentionDays: 1 })
  record(
    "retention PUT without confirmGatewayRetention returns 409",
    refused.status === 409,
    `status=${refused.status} body=${refused.text.slice(0, 160)}`,
  )
  const accepted = await admin("PUT", "/api/v1/memory", {
    gatewaySessionRetentionDays: 1,
    confirmGatewayRetention: true,
  })
  await sleep(1500)
  const audit = await psql(
    CONTEXT.admin_db_url,
    `select count(*) from audit_trail where created_at > '${since}' and details->>'gatewayRetentionConfirmed' = 'true' and details->'after'->>'gatewaySessionRetentionDays' = '1'`,
  )
  record(
    "retention PUT with confirmation returns 200 and writes an audit row",
    accepted.status === 200 && Number(audit) === 1,
    `status=${accepted.status} audit_rows=${audit}`,
  )
}

async function backdate(ids: string[]): Promise<void> {
  const list = ids.map((id) => `'${id}'`).join(",")
  await psql(
    CONTEXT.gateway_db_url,
    `begin; set local session_replication_role = replica; update chat_sessions set updated_at = now() - interval '3 days' where id in (${list}); commit;`,
  )
}

async function existing(ids: string[]): Promise<string[]> {
  const list = ids.map((id) => `'${id}'`).join(",")
  const rows = await psql(CONTEXT.gateway_db_url, `select id from chat_sessions where id in (${list})`)
  return rows ? rows.split("\n") : []
}

async function purgeChecks(): Promise<void> {
  const staleA = [await newGatewaySession(), await newGatewaySession()]
  const staleB = [await newGatewaySession(CONTEXT.second_token)]
  const fresh = await newGatewaySession()
  await backdate([...staleA, ...staleB])
  const ages = await psql(
    CONTEXT.gateway_db_url,
    `select count(*) from chat_sessions where id in (${[...staleA, ...staleB].map((id) => `'${id}'`).join(",")}) and updated_at < now() - interval '2 days'`,
  )
  record("stale sessions backdated in the throwaway gateway DB", Number(ages) === 3, `backdated=${ages}`)
  await sleep(32_000)
  const listed = await gateway("GET", "/api/v1/sessions")
  const gone = await (async () => {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await sleep(1000)
      const left = await existing([...staleA, ...staleB])
      if (left.length === 0) return true
    }
    return false
  })()
  const survivor = await existing([fresh])
  record(
    "sweep triggered by the sessions list deletes the stale sessions",
    listed.status === 200 && gone,
    `list_status=${listed.status} stale_deleted=${gone}`,
  )
  record("a fresh session survives the sweep", survivor.length === 1, `fresh_present=${survivor.length === 1}`)
  const entries = await (async () => {
    for (let attempt = 0; attempt < 15; attempt += 1) {
      const found = (await auditEntries()).filter((entry) => entry.action === ACTION)
      if (found.length > 0) return found
      await sleep(2000)
    }
    return []
  })()
  const latest = entries[0]
  const details = (latest?.details ?? {}) as {
    initiatedBy?: string
    sessionsPurged?: number
    users?: { userId: string; sessionsPurged: number }[]
    retentionDays?: number
  }
  const counts = Object.fromEntries((details.users ?? []).map((user) => [user.userId, user.sessionsPurged]))
  const expected = { [CONTEXT.user_a]: 2, [CONTEXT.user_b]: 1 }
  const countsMatch = Object.entries(expected).every(([user, count]) => counts[user] === count)
  record(
    "session-retention audit row in the console audit trail with per-user counts and system initiator",
    entries.length > 0 &&
      details.initiatedBy === "system" &&
      details.sessionsPurged === 3 &&
      details.retentionDays === 1 &&
      countsMatch,
    `rows=${entries.length} details=${JSON.stringify(details)}`,
  )
}

export async function retentionChecks(): Promise<void> {
  await confirmationChecks()
  await purgeChecks()
  await admin("PUT", "/api/v1/memory", { gatewaySessionRetentionDays: null })
}
