import { isIPv6 } from "node:net"
import { z } from "zod"
import { and, count, desc, eq, gte, lt, sql, type SQL } from "drizzle-orm"
import { Page } from "@vindcom/platform-core/http/page"
import { withTenantDbTransaction, type Database } from "#db"
import { decodePageCursor, invalidCursor, keysetPage, microsecondInstant } from "#lib/server/paginate.ts"
import { webAccessEventTable } from "#schema"
import { HouseTimestamp } from "@vindcom/platform-core/schemas/house-timestamp"
import { GatewayRecordsApi } from "@vindcom/platform-core/internal-api/gateway-records"
import { issuesOf, type InvalidRequestIssue } from "@vindcom/platform-core/http/api-error"

export const WEB_ACCESS_EVENT_KINDS = ["search", "fetch", "shell_egress", "mcp"] as const
export const WEB_ACCESS_EVENT_OUTCOMES = ["allowed", "blocked", "would_block", "error"] as const
export const WEB_ACCESS_EVENT_CATEGORIES = ["general", "news", "science", "it"] as const
export const WEB_ACCESS_EVENT_RETENTION_DAYS = 90
export const WEB_ACCESS_EVENTS_PER_REQUEST = 100
export const WEB_ACCESS_ACTIVITY_MAX_PAGE_SIZE = 100
export const WEB_ACCESS_ACTIVITY_DEFAULT_PAGE_SIZE = 25

const DAY_MS = 24 * 60 * 60 * 1000
const MAX_COUNT = 1_000_000
const MAX_UTF16_UNITS_PER_CODE_POINT = 2
const MAX_HOST_LENGTH = 253
const MAX_USER_SUBJECT_LENGTH = 256
const MAX_QUERY_LENGTH = 500
export const WEB_ACCESS_ACTIVITY_COUNT_CAP = 10_000

const MAX_HOST_INPUT_LENGTH = 1024
const DNS_HOSTNAME = /^(?=.{1,253}$)[a-z0-9_-]{1,63}(?:\.[a-z0-9_-]{1,63})*$/
const BRACKETED = /^\[([^\]]+)\]$/
const URL_CHARACTER = /[\s\p{Cc}:/\\@?#[\]]/u

export function codePointLength(value: string): number {
  return [...value].length
}

function bareIPv6(value: string): string | undefined {
  const inner = BRACKETED.exec(value)?.[1] ?? value
  return isIPv6(inner) ? inner : undefined
}

export function isUrlShapedHost(value: string): boolean {
  const trimmed = value.trim()
  return bareIPv6(trimmed.toLowerCase()) === undefined && URL_CHARACTER.test(trimmed)
}

export function recordableHost(value: string): string | undefined {
  const lowered = value.trim().replace(/\.+$/, "").toLowerCase()
  const address = bareIPv6(lowered)
  if (address !== undefined) return address
  return DNS_HOSTNAME.test(lowered) ? lowered : undefined
}

function boundedText(maxCharacters: number) {
  return z
    .string()
    .max(maxCharacters * MAX_UTF16_UNITS_PER_CODE_POINT)
    .refine((value) => codePointLength(value) <= maxCharacters, `must be at most ${maxCharacters} characters`)
}

export const WebAccessHost = z
  .string()
  .max(MAX_HOST_INPUT_LENGTH)
  .refine((value) => value.trim().length > 0, "host must not be empty")
  .refine((value) => !isUrlShapedHost(value), "host must be a hostname or IP address, not a URL")
  .transform(recordableHost)

export const WebAccessEventKind = z.enum(WEB_ACCESS_EVENT_KINDS)
export const WebAccessEventOutcome = z.enum(WEB_ACCESS_EVENT_OUTCOMES)

export const WebAccessEventInput = z
  .object({
    occurredAt: HouseTimestamp.Schema,
    userSubject: boundedText(MAX_USER_SUBJECT_LENGTH)
      .transform((value) => value.trim())
      .refine((value) => value.length > 0, "userSubject is required"),
    kind: WebAccessEventKind,
    outcome: WebAccessEventOutcome,
    host: WebAccessHost.optional(),
    query: boundedText(MAX_QUERY_LENGTH).optional(),
    category: z.enum(WEB_ACCESS_EVENT_CATEGORIES).optional(),
    resultCount: z.number().int().min(0).max(MAX_COUNT).optional(),
    withheldCount: z.number().int().min(0).max(MAX_COUNT).optional(),
    detail: GatewayRecordsApi.WebAccessDetail.optional(),
    categoryId: GatewayRecordsApi.WebAccessCategoryId.optional(),
    clientReported: z.boolean(),
  })
  .strict()
  .refine((event) => (event.detail === "category") === (event.categoryId !== undefined), {
    message: "categoryId is required for a category detail and allowed only there",
    path: ["categoryId"],
  })

export type WebAccessEventInput = z.infer<typeof WebAccessEventInput>

export const WebAccessEventBatch = z
  .object({
    events: z.array(z.unknown()).min(1).max(WEB_ACCESS_EVENTS_PER_REQUEST),
  })
  .strict()

export type WebAccessEventBatch = z.infer<typeof WebAccessEventBatch>

export interface RejectedWebAccessEvent {
  readonly index: number
  readonly issues: readonly InvalidRequestIssue[]
}

export interface PartitionedWebAccessEvents {
  readonly accepted: readonly WebAccessEventInput[]
  readonly rejected: readonly RejectedWebAccessEvent[]
}

function clipped(text: string): string {
  return [...text].slice(0, GatewayRecordsApi.MAX_REJECTED_ISSUE_TEXT).join("")
}

function rejectionIssues(error: z.ZodError): InvalidRequestIssue[] {
  return issuesOf(error)
    .slice(0, GatewayRecordsApi.MAX_REJECTED_ISSUES)
    .map((issue) => ({ path: clipped(issue.path), message: clipped(issue.message) }))
}

export function partitionWebAccessEvents(events: readonly unknown[]): PartitionedWebAccessEvents {
  const results = events.map((event, index) => ({ index, parsed: WebAccessEventInput.safeParse(event) }))
  return {
    accepted: results.flatMap(({ parsed }) => (parsed.success ? [parsed.data] : [])),
    rejected: results.flatMap(({ index, parsed }) =>
      parsed.success ? [] : [{ index, issues: rejectionIssues(parsed.error) }],
    ),
  }
}

export function retentionCutoff(now: Date): Date {
  return new Date(now.getTime() - WEB_ACCESS_EVENT_RETENTION_DAYS * DAY_MS)
}

function toRow(tenantId: string, event: WebAccessEventInput) {
  return {
    tenantId,
    occurredAt: new Date(event.occurredAt),
    userSubject: event.userSubject,
    kind: event.kind,
    outcome: event.outcome,
    host: event.host ?? null,
    query: event.query ?? null,
    category: event.category ?? null,
    resultCount: event.resultCount ?? null,
    withheldCount: event.withheldCount ?? null,
    detail: event.detail ?? null,
    categoryId: event.categoryId ?? null,
    clientReported: event.clientReported,
  }
}

export type WebAccessEventWriter = Pick<Database, "delete" | "insert">
export type WebAccessEventReader = Pick<Database, "select">

export async function insertWebAccessEventsWithRetention(
  writer: WebAccessEventWriter,
  tenantId: string,
  events: readonly WebAccessEventInput[],
  now: Date,
): Promise<number> {
  const rows = events.map((event) => toRow(tenantId, event))
  await writer
    .delete(webAccessEventTable)
    .where(and(eq(webAccessEventTable.tenantId, tenantId), lt(webAccessEventTable.occurredAt, retentionCutoff(now))))
  await writer.insert(webAccessEventTable).values(rows)
  return rows.length
}

export async function recordWebAccessEvents(
  tenantId: string,
  events: readonly WebAccessEventInput[],
  now: Date = new Date(),
): Promise<number> {
  if (events.length === 0) return 0
  return withTenantDbTransaction(tenantId, async (tx) => insertWebAccessEventsWithRetention(tx, tenantId, events, now))
}

const WebAccessActivityFilterShape = {
  kind: WebAccessEventKind.optional(),
  outcome: WebAccessEventOutcome.optional(),
}

export const WebAccessActivityFilter = z.strictObject(WebAccessActivityFilterShape)
export type WebAccessActivityFilter = z.infer<typeof WebAccessActivityFilter>

export const WebAccessActivityQuery = z.strictObject({
  ...WebAccessActivityFilterShape,
  ...Page.queryShape({
    defaultLimit: WEB_ACCESS_ACTIVITY_DEFAULT_PAGE_SIZE,
    maxLimit: WEB_ACCESS_ACTIVITY_MAX_PAGE_SIZE,
  }),
})

export type WebAccessActivityQuery = z.infer<typeof WebAccessActivityQuery>

export interface WebAccessActivityEvent {
  readonly id: string
  readonly occurredAt: string
  readonly userSubject: string
  readonly kind: string
  readonly outcome: string
  readonly host: string | null
  readonly query: string | null
  readonly category: string | null
  readonly resultCount: number | null
  readonly withheldCount: number | null
  readonly detail: GatewayRecordsApi.WebAccessDetail | null
  readonly categoryId: string | null
  readonly clientReported: boolean
}

export interface WebAccessActivityCount {
  readonly total: number
  readonly totalCapped: boolean
}

const positionSql = sql<string>`to_char(${webAccessEventTable.occurredAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`

function activityPageKind(filter: WebAccessActivityFilter): string {
  return `web-access-activity:${filter.kind ?? ""}:${filter.outcome ?? ""}`
}

function activityFilter(tenantId: string, filter: WebAccessActivityFilter, now: Date): SQL | undefined {
  return and(
    eq(webAccessEventTable.tenantId, tenantId),
    gte(webAccessEventTable.occurredAt, retentionCutoff(now)),
    ...(filter.kind ? [eq(webAccessEventTable.kind, filter.kind)] : []),
    ...(filter.outcome ? [eq(webAccessEventTable.outcome, filter.outcome)] : []),
  )
}

function olderThan(cursor: string | undefined, kind: string): SQL | undefined {
  if (cursor === undefined) return undefined
  const [position, id] = decodePageCursor(cursor, kind)
  const at = microsecondInstant(position)
  const parsedId = z.string().uuid().safeParse(id)
  if (!parsedId.success) throw invalidCursor()
  return sql`(${webAccessEventTable.occurredAt}, ${webAccessEventTable.id}) < (${at}::timestamptz, ${parsedId.data}::uuid)`
}

export async function selectWebAccessEventsPage(
  reader: WebAccessEventReader,
  tenantId: string,
  query: WebAccessActivityQuery,
  now: Date,
): Promise<Page.List<WebAccessActivityEvent>> {
  const kind = activityPageKind(query)
  const rows = await reader
    .select({
      id: webAccessEventTable.id,
      occurredAt: webAccessEventTable.occurredAt,
      position: positionSql,
      userSubject: webAccessEventTable.userSubject,
      kind: webAccessEventTable.kind,
      outcome: webAccessEventTable.outcome,
      host: webAccessEventTable.host,
      query: webAccessEventTable.query,
      category: webAccessEventTable.category,
      resultCount: webAccessEventTable.resultCount,
      withheldCount: webAccessEventTable.withheldCount,
      detail: webAccessEventTable.detail,
      categoryId: webAccessEventTable.categoryId,
      clientReported: webAccessEventTable.clientReported,
    })
    .from(webAccessEventTable)
    .where(and(activityFilter(tenantId, query, now), olderThan(query.cursor, kind)))
    .orderBy(desc(webAccessEventTable.occurredAt), desc(webAccessEventTable.id))
    .limit(query.limit + 1)
  const page = keysetPage(rows, query.limit, { kind, key: (row) => [row.position, row.id] })
  return {
    data: page.data.map(({ position: _position, ...row }) => ({ ...row, occurredAt: row.occurredAt.toISOString() })),
    nextCursor: page.nextCursor,
  }
}

export async function countWebAccessEvents(
  reader: WebAccessEventReader,
  tenantId: string,
  filter: WebAccessActivityFilter,
  now: Date,
): Promise<WebAccessActivityCount> {
  const cappedMatches = reader
    .select({ id: webAccessEventTable.id })
    .from(webAccessEventTable)
    .where(activityFilter(tenantId, filter, now))
    .limit(WEB_ACCESS_ACTIVITY_COUNT_CAP + 1)
    .as("capped_matches")
  const [counted] = await reader.select({ value: count() }).from(cappedMatches)
  const matched = counted?.value ?? 0
  return {
    total: Math.min(matched, WEB_ACCESS_ACTIVITY_COUNT_CAP),
    totalCapped: matched > WEB_ACCESS_ACTIVITY_COUNT_CAP,
  }
}

export async function listWebAccessEvents(
  tenantId: string,
  query: WebAccessActivityQuery,
  now: Date = new Date(),
): Promise<Page.List<WebAccessActivityEvent>> {
  return withTenantDbTransaction(tenantId, async (tx) => selectWebAccessEventsPage(tx, tenantId, query, now))
}

export async function countWebAccessActivity(
  tenantId: string,
  filter: WebAccessActivityFilter,
  now: Date = new Date(),
): Promise<WebAccessActivityCount> {
  return withTenantDbTransaction(tenantId, async (tx) => countWebAccessEvents(tx, tenantId, filter, now))
}
