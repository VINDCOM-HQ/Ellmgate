export type AskedRequest = {
  readonly sessionId: string
  readonly rootSessionId?: string
  readonly agent?: string
}

export function askedInSession(request: AskedRequest, sessionId: string | undefined): boolean {
  if (!sessionId) return false
  return request.sessionId === sessionId || request.rootSessionId === sessionId
}

export function askedBy(request: AskedRequest, openSessionId: string | undefined): string | undefined {
  if (!request.agent || request.sessionId === openSessionId) return undefined
  return `Asked by the ${request.agent} sub-agent`
}

export function askingSubject(request: Pick<AskedRequest, "agent">): string {
  return request.agent ? `Ellmgate's ${request.agent} sub-agent` : "Ellmgate"
}
