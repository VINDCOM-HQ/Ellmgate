import { z } from "zod"
import { errorEnvelope } from "@vindcom/platform-core/http/error-body"
import { Page } from "@vindcom/platform-core/http/page"
import { consoleFetch, UNEXPECTED_REPLY, type ConsoleFetch } from "#lib/console-fetch.ts"

const DEFAULT_PAGE_CAP = 100
const ListBody = z.object({ data: z.array(z.unknown()), nextCursor: Page.Cursor.nullable().optional() })

function withCursor(path: string, cursor: string | null): string {
  if (cursor === null) return path
  return `${path}${path.includes("?") ? "&" : "?"}cursor=${encodeURIComponent(cursor)}`
}

function unexpectedReply(): Response {
  return Response.json(
    errorEnvelope({ status: 502, code: UNEXPECTED_REPLY, message: "The admin console sent an unexpected reply" }),
    { status: 502 },
  )
}

type JoinPage = (collected: readonly unknown[], page: readonly unknown[]) => readonly unknown[]

const appendPage: JoinPage = (collected, page) => [...collected, ...page]
const prependOlderPage: JoinPage = (collected, page) => [...page, ...collected]

export function createAllPages(fetchPage: ConsoleFetch, pageCap = DEFAULT_PAGE_CAP, join: JoinPage = appendPage) {
  return async function allPages(path: string): Promise<Response> {
    const collect = async (cursor: string | null, items: readonly unknown[], pages: number): Promise<Response> => {
      const response = await fetchPage(withCursor(path, cursor))
      if (!response.ok) return response
      const body = ListBody.safeParse(await response.json().catch(() => undefined))
      if (!body.success) return unexpectedReply()
      const collected = join(items, body.data.data)
      if (!body.data.nextCursor || pages + 1 >= pageCap) return Response.json({ data: collected })
      return collect(body.data.nextCursor, collected, pages + 1)
    }
    return collect(null, [], 0)
  }
}

export function createTranscriptPages(fetchPage: ConsoleFetch, pageCap = DEFAULT_PAGE_CAP) {
  return createAllPages(fetchPage, pageCap, prependOlderPage)
}

export const allPages = createAllPages(consoleFetch)

export const allTranscriptPages = createTranscriptPages(consoleFetch)
