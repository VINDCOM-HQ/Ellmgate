import { admin, CONTEXT, nonAdmin, psql, record, sleep } from "./lib"

const SCRIPT_TEXT = "<script>alert('live-e2e')</script>"
const PROMPT_TEXT = "LIVE-E2E-SECRET-PROMPT you are a pirate"

export async function formatterChecks(): Promise<void> {
  const page = await admin("GET", "/formatters")
  record("/formatters page returns 404", page.status === 404, `status=${page.status}`)
  const api = await admin("GET", "/api/v1/formatters")
  record("/api/v1/formatters returns 404", api.status === 404, `status=${api.status}`)
  const table = await psql(
    CONTEXT.admin_db_url,
    "select coalesce(to_regclass('public.managed_formatter')::text, 'absent')",
  )
  const applied = await psql(
    CONTEXT.admin_db_url,
    "select count(*) from information_schema.tables where table_name ilike '%migration%'",
  )
  record(
    "managed_formatter table is absent after 0194",
    table === "absent",
    `to_regclass=${table} migration_tables=${applied}`,
  )
}

async function auditRowsSince(since: string): Promise<string[]> {
  const rows = await psql(
    CONTEXT.admin_db_url,
    `select details::text from audit_trail where created_at > '${since}' and (resource ilike '%memory%' or details::text ilike '%"section": "memory"%' or details::text ilike '%"section":"memory"%') order by created_at`,
  )
  return rows ? rows.split("\n") : []
}

export async function memorySecurityChecks(): Promise<void> {
  const denied = await nonAdmin("GET", "/api/v1/memory")
  record("non-admin GET /api/v1/memory returns 403", denied.status === 403, `status=${denied.status}`)

  const since = await psql(CONTEXT.admin_db_url, "select now()::text")
  const put = await admin("PUT", "/api/v1/memory", {
    compactionThresholdPercent: 70,
    customSystemPrompt: PROMPT_TEXT,
    preCompactHook: SCRIPT_TEXT,
    sessionStartHook: SCRIPT_TEXT,
  })
  await sleep(1500)
  const rows = await auditRowsSince(since)
  const joined = rows.join("\n")
  const leaked = [SCRIPT_TEXT, PROMPT_TEXT, "customSystemPrompt", "preCompactHook", "sessionStartHook"].filter(
    (needle) => joined.includes(needle),
  )
  record(
    "memory PUT audit row contains no script or prompt text",
    put.status === 200 && rows.length > 0 && leaked.length === 0,
    `status=${put.status} audit_rows=${rows.length} leaked=${JSON.stringify(leaked)}`,
  )

  const settings = await admin("GET", "/api/v1/memory")
  const data = ((settings.json as { data?: Record<string, unknown> } | null)?.data ?? {}) as Record<string, unknown>
  const personalisation = data.personalisationEnabled
  const created = await admin("POST", "/api/v1/user-memory", {
    content: "live e2e memory",
    category: "context",
    source: "explicit",
  })
  record(
    "POST /api/v1/user-memory returns 403 when personalisation is off",
    personalisation !== true && created.status === 403,
    `personalisationEnabled=${String(personalisation)} status=${created.status} body=${created.text.slice(0, 120)}`,
  )
  await admin("PUT", "/api/v1/memory", { compactionThresholdPercent: null })
}
