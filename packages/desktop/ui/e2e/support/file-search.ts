import type { Page, Response } from "@playwright/test"

export const FILE_SEARCH_PATH = "/api/v1/workspaces/current/search/files"

const forwardSlashes = (text: string) => text.replaceAll("\\", "/").trim()

export function answersFileSearch(url: string, query: string): boolean {
  const parsed = new URL(url)
  if (!parsed.pathname.endsWith(FILE_SEARCH_PATH)) return false
  return forwardSlashes(parsed.searchParams.get("query") ?? "") === forwardSlashes(query)
}

export function fileSearchAnswered(page: Page, query: string): Promise<Response> {
  return page.waitForResponse((response) => answersFileSearch(response.url(), query), { timeout: 0 })
}
