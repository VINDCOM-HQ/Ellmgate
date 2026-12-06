import { z } from "zod"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { Page } from "@vindcom/platform-core/http/page"

export type PageKey = Page.Key

export type PageOptions<T> = Page.Options<T>

const MICROSECOND_INSTANT = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z$/

export function microsecondInstant(value: string | number): string {
  if (typeof value !== "string" || !MICROSECOND_INSTANT.test(value) || Number.isNaN(Date.parse(value))) {
    throw invalidCursor()
  }
  return value
}

const KeyPart = z.union([z.string().max(320), z.number().finite()])

const Position = z.strictObject({
  v: z.literal(1),
  k: z.string().min(1).max(192),
  p: z.tuple([KeyPart, z.string().min(1).max(128)]),
})

export function invalidCursor(): ApiError {
  return new ApiError(400, "The cursor is not valid", "invalid_cursor")
}

export function encodePageCursor(kind: string, key: PageKey): string {
  return Buffer.from(JSON.stringify({ v: 1, k: kind, p: key }), "utf8").toString("base64url")
}

export function decodePageCursor(cursor: string, kind: string): PageKey {
  if (!Page.Cursor.safeParse(cursor).success) throw invalidCursor()
  const parsed = (() => {
    try {
      return Position.safeParse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")))
    } catch {
      return null
    }
  })()
  if (!parsed?.success || parsed.data.k !== kind || encodePageCursor(kind, parsed.data.p) !== cursor)
    throw invalidCursor()
  return parsed.data.p
}

function comparePart(left: string | number, right: string | number): number {
  if (typeof left === "number" && typeof right === "number") return left - right
  const a = String(left)
  const b = String(right)
  return a < b ? -1 : a > b ? 1 : 0
}

export function compareKeys(left: PageKey, right: PageKey): number {
  return comparePart(left[0], right[0]) || comparePart(left[1], right[1])
}

export function keysetPage<T>(rows: readonly T[], limit: number, options: PageOptions<T>): Page.List<T> {
  const data = rows.slice(0, limit)
  const last = data.at(-1)
  const nextCursor =
    rows.length > limit && last !== undefined ? encodePageCursor(options.kind, options.key(last)) : null
  return { data, nextCursor }
}

export function paginate<T>(items: readonly T[], page: Page.Query, options: PageOptions<T>): Page.List<T> {
  const after = page.cursor === undefined ? null : decodePageCursor(page.cursor, options.kind)
  const ordered = items
    .map((item) => ({ item, key: options.key(item) }))
    .sort((left, right) => compareKeys(left.key, right.key))
    .filter((entry) => after === null || compareKeys(entry.key, after) > 0)
    .map((entry) => entry.item)
  return keysetPage(ordered.slice(0, page.limit + 1), page.limit, options)
}

export function pageResponse<T>(page: Page.List<T>, headers: HeadersInit = {}): Response {
  const merged = new Headers(headers)
  merged.set("Cache-Control", "no-store")
  return Response.json({ data: page.data, nextCursor: page.nextCursor }, { headers: merged })
}
