import { z } from "zod"
import { and, eq, gte, inArray, isNotNull, isNull, lt, sql, type SQL } from "drizzle-orm"
import { db } from "#db"
import { chatSessionTable, tokenUsageEventTable } from "#schema"
import { AgentHarness } from "@vindcom/platform-core/schemas/agent-harness"
import { IsoDate, checkUsageRange } from "./usage-range"
import { TOKEN_USAGE_SOURCES } from "./token-usage-source"

const e = tokenUsageEventTable
const c = chatSessionTable

const MAX_ROWS = 500
const UUID_PATTERN = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"
const DAY_MS = 86_400_000

export namespace PersonaUsage {
  export const ATTRIBUTED_SOURCES: readonly string[] = [TOKEN_USAGE_SOURCES.CONSOLE_ASSISTANT, TOKEN_USAGE_SOURCES.ADMIN_CHAT]

  export const GROUPS = ["persona", "day", "user"] as const

  export const Query = z
    .strictObject({
      from: IsoDate,
      to: IsoDate,
      groupBy: z.enum(GROUPS).default("persona"),
      persona: AgentHarness.AgentName.optional(),
    })
    .superRefine(checkUsageRange)

  export type Query = z.infer<typeof Query>

  export type Range = { readonly from: string; readonly to: string }

  export type Scope = { readonly tenantId: string; readonly departmentIds: readonly string[] | null }

  export type Totals = {
    readonly inputTokens: number
    readonly outputTokens: number
    readonly reasoningTokens: number
    readonly cacheReadTokens: number
    readonly cacheWriteTokens: number
    readonly costMicroCents: number
    readonly requestCount: number
  }

  export type Row = Totals & {
    readonly personaName?: string
    readonly date?: string
    readonly userId?: string
  }

  export type Report = {
    readonly rows: readonly Row[]
    readonly total: Totals
    readonly unattributed: Totals
    readonly period: Totals
    readonly truncated: boolean
    readonly attributedSources: readonly string[]
  }

  export type Rows = { readonly rows: readonly Row[]; readonly truncated: boolean }

  const persona = sql<string | null>`COALESCE(${e.personaName}, ${c.persona})`

  const sums = {
    inputTokens: sql<number>`COALESCE(SUM(${e.inputTokens}), 0)::bigint`,
    outputTokens: sql<number>`COALESCE(SUM(${e.outputTokens}), 0)::bigint`,
    reasoningTokens: sql<number>`COALESCE(SUM(${e.reasoningTokens}), 0)::bigint`,
    cacheReadTokens: sql<number>`COALESCE(SUM(${e.cacheReadTokens}), 0)::bigint`,
    cacheWriteTokens: sql<number>`COALESCE(SUM(${e.cacheWriteTokens}), 0)::bigint`,
    costMicroCents: sql<number>`COALESCE(SUM(${e.costMicroCents}), 0)::bigint`,
    requestCount: sql<number>`COUNT(*)::bigint`,
  }

  const TOTAL_KEYS = Object.keys(sums) as (keyof Totals)[]

  const cost = sql`COALESCE(SUM(${e.costMicroCents}), 0)`

  const day = sql<string>`to_char(${e.eventTime} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`

  function totalsOf(row: Readonly<Record<string, unknown>> | undefined): Totals {
    return Object.fromEntries(TOTAL_KEYS.map((key) => [key, Number(row?.[key]) || 0])) as Totals
  }

  function sessionJoin(): SQL {
    return and(
      sql`${c.id} = CASE WHEN ${e.sessionId} ~* ${UUID_PATTERN} THEN ${e.sessionId}::uuid END`,
      eq(c.tenantId, e.tenantId),
      eq(c.userId, e.userId),
      inArray(e.usageSource, [...ATTRIBUTED_SOURCES]),
      isNull(e.personaName),
    ) as SQL
  }

  function nextDay(date: string): Date {
    return new Date(Date.parse(`${date}T00:00:00Z`) + DAY_MS)
  }

  function scoped(scope: Scope, range: Range): SQL[] {
    return [
      eq(e.tenantId, scope.tenantId),
      gte(e.eventTime, new Date(`${range.from}T00:00:00Z`)),
      lt(e.eventTime, nextDay(range.to)),
      ...(scope.departmentIds === null ? [] : [inArray(e.departmentId, [...scope.departmentIds])]),
    ]
  }

  function personaFilter(name: string | undefined): SQL {
    return name === undefined ? isNotNull(persona) : eq(persona, name)
  }

  const GROUP_COLUMNS = {
    persona: { personaName: persona },
    day: { date: day },
    user: { userId: e.userId },
  } as const

  const GROUP_ORDER: Readonly<Record<Query["groupBy"], SQL[]>> = {
    persona: [sql`${cost} DESC`, sql`${persona} ASC`],
    day: [sql`${day} ASC`],
    user: [sql`${cost} DESC`, sql`${e.userId} ASC`],
  }

  async function grouped(conditions: SQL[], groupBy: Query["groupBy"]): Promise<Row[]> {
    const columns = GROUP_COLUMNS[groupBy]
    const rows = await db()
      .select({ ...columns, ...sums })
      .from(e)
      .leftJoin(c, sessionJoin())
      .where(and(...conditions))
      .groupBy(...Object.values(columns))
      .orderBy(...GROUP_ORDER[groupBy])
      .limit(MAX_ROWS + 1)
    return rows.map((row) => ({ ...row, ...totalsOf(row) }) as Row)
  }

  function capped(rows: readonly Row[]): Rows {
    return { rows: rows.slice(0, MAX_ROWS), truncated: rows.length > MAX_ROWS }
  }

  function noAccess(scope: Scope): boolean {
    return scope.departmentIds !== null && scope.departmentIds.length === 0
  }

  export async function rows(scope: Scope, query: Query): Promise<Rows> {
    if (noAccess(scope)) return { rows: [], truncated: false }
    return capped(await grouped([...scoped(scope, query), personaFilter(query.persona)], query.groupBy))
  }

  async function totals(conditions: SQL[]): Promise<Totals> {
    const [row] = await db().select(sums).from(e).leftJoin(c, sessionJoin()).where(and(...conditions))
    return totalsOf(row)
  }

  export async function report(scope: Scope, query: Query): Promise<Report> {
    if (noAccess(scope)) {
      const none = totalsOf(undefined)
      return { rows: [], truncated: false, total: none, unattributed: none, period: none, attributedSources: ATTRIBUTED_SOURCES }
    }
    const range = scoped(scope, query)
    const attributed = [...range, personaFilter(query.persona)]
    const [grouping, total, unattributed, period] = await Promise.all([
      grouped(attributed, query.groupBy).then(capped),
      totals(attributed),
      totals([...range, isNull(persona)]),
      totals(range),
    ])
    return { ...grouping, total, unattributed, period, attributedSources: ATTRIBUTED_SOURCES }
  }

  export async function summaryByPersona(scope: Scope, range: Range): Promise<Record<string, Totals>> {
    const { rows } = await report(scope, { ...range, groupBy: "persona" })
    return Object.fromEntries(rows.flatMap((row) => (row.personaName ? [[row.personaName, totalsOf(row)]] : [])))
  }

  export function lastDays(days: number, now: Date = new Date()): Range {
    const to = now.toISOString().slice(0, 10)
    const from = new Date(now.getTime() - (days - 1) * DAY_MS).toISOString().slice(0, 10)
    return { from, to }
  }
}
