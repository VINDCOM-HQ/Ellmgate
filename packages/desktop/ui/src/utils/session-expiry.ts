import { z } from "zod"
import { engineRefusalOf } from "@ellmgate-ai/sdk"
import { Reauthentication } from "@vindcom/platform-core/auth/reauthentication"

export const SESSION_EXPIRED_EVENT = "ellmgate:session-expired"
export const ENGINE_SESSION_EXPIRED_CODE = Reauthentication.SESSION_EXPIRED
export const ENGINE_REAUTHENTICATION_REQUIRED_CODE = Reauthentication.REAUTHENTICATION_REQUIRED
const ENGINE_SESSION_EXPIRED_EVENT = "sign_in.expired"
const MAX_BODY_BYTES = 4096

const Announcement = z.object({ code: Reauthentication.Code })

export function isEngineSessionExpired(type: string): boolean {
  return type === ENGINE_SESSION_EXPIRED_EVENT
}

export function announceSessionExpired(code: Reauthentication.Code = Reauthentication.SESSION_EXPIRED): void {
  window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT, { detail: { code } }))
}

export const SESSION_RESTORED_EVENT = "ellmgate:session-restored"

export function announceSessionRestored(): void {
  window.dispatchEvent(new CustomEvent(SESSION_RESTORED_EVENT))
}

export function onSessionRestored(run: () => void): () => void {
  const listener = () => run()
  window.addEventListener(SESSION_RESTORED_EVENT, listener)
  return () => window.removeEventListener(SESSION_RESTORED_EVENT, listener)
}

export function sessionExpiryCode(event: Event): Reauthentication.Code {
  const detail = event instanceof CustomEvent ? event.detail : null
  const parsed = Announcement.safeParse(detail)
  return parsed.success ? parsed.data.code : Reauthentication.SESSION_EXPIRED
}

async function sessionExpiredCode(response: Response): Promise<Reauthentication.Code | null> {
  if (response.status !== 401) return null
  const text = await response
    .clone()
    .text()
    .catch(() => "")
  if (text.length === 0 || text.length > MAX_BODY_BYTES) return null
  try {
    const parsed = Reauthentication.Code.safeParse(engineRefusalOf(JSON.parse(text), response.status).code)
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export type Fetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export function withSessionExpiry(fetcher: Fetcher): typeof fetch {
  const wrapped = async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await fetcher(input, init)
    const code = await sessionExpiredCode(response)
    if (code) announceSessionExpired(code)
    return response
  }
  return wrapped as typeof fetch
}
