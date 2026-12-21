export type PendingRequest = {
  readonly id: string
  readonly sessionId: string
  readonly rootSessionId?: string
  readonly agent?: string
}

type PendingBySession<T> = Readonly<Record<string, readonly T[] | undefined>>

const oldestFirst = (a: PendingRequest, b: PendingRequest) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

export function pendingForSession<T extends PendingRequest>(
  bySession: PendingBySession<T>,
  sessionId: string | undefined,
): T | undefined {
  if (!sessionId) return undefined
  const own = bySession[sessionId]?.[0]
  if (own) return own
  return Object.entries(bySession)
    .filter(([key]) => key !== sessionId)
    .flatMap(([, requests]) => requests ?? [])
    .filter((request) => request.rootSessionId === sessionId)
    .toSorted(oldestFirst)[0]
}

export function askingAgent(request: PendingRequest, openSessionId: string | undefined): string | undefined {
  if (!request.agent || request.sessionId === openSessionId) return undefined
  return request.agent
}

export function blocksComposer(request: PendingRequest | undefined, openSessionId: string | undefined): boolean {
  return !!request && request.sessionId === openSessionId
}
