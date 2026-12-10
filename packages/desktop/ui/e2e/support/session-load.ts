import type { Page, Response, Route } from "@playwright/test"

export const WORKSPACE_PATHS_PATH = "/api/v1/workspaces/current/paths"
export const WORKSPACE_HEADER = "x-ellmgate-workspace"

export function sessionMessagesPath(sessionId: string): string {
  return `/api/v1/sessions/${sessionId}/messages`
}

export function sessionDataPaths(sessionId?: string): readonly string[] {
  return sessionId ? [WORKSPACE_PATHS_PATH, sessionMessagesPath(sessionId)] : [WORKSPACE_PATHS_PATH]
}

export function answers(url: string, path: string): boolean {
  return new URL(url).pathname.endsWith(path)
}

export function asksForProjectFolder(url: string, headers: Readonly<Record<string, string>>): boolean {
  return answers(url, WORKSPACE_PATHS_PATH) && Boolean(headers[WORKSPACE_HEADER])
}

export type HeldProjectFolder = { readonly release: () => void }

export async function holdProjectFolder(page: Page): Promise<HeldProjectFolder> {
  const gate = Promise.withResolvers<void>()
  const handler = async (route: Route) => {
    const request = route.request()
    if (asksForProjectFolder(request.url(), request.headers())) await gate.promise
    await route.fallback()
  }
  await page.route(`**${WORKSPACE_PATHS_PATH}`, handler)
  return { release: gate.resolve }
}

export function sessionDataLoaded(page: Page, sessionId?: string): Promise<readonly Response[]> {
  return Promise.all(
    sessionDataPaths(sessionId).map((path) =>
      page.waitForResponse((response) => answers(response.url(), path), { timeout: 0 }),
    ),
  )
}
