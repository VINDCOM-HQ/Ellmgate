import { createHash } from "node:crypto"
import { passwordBreachLookupMode, type PasswordBreachLookupMode } from "#runtime-env"
import { logger } from "#lib/server/server-logger.ts"

const RANGE_LINE = /^([0-9A-F]{35}):(\d+)$/i
const LINE_BREAK = /\r?\n/
const MAX_RANGE_BODY_CHARS = 1_048_576
const PREFIX_LENGTH = 5

type UnavailableReason = "timeout" | "network" | "http_status" | "malformed"

function sha1Parts(password: string): { readonly prefix: string; readonly suffix: string } {
  const digest = createHash("sha1").update(password, "utf8").digest("hex").toUpperCase()
  return { prefix: digest.slice(0, PREFIX_LENGTH), suffix: digest.slice(PREFIX_LENGTH) }
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")
}

function unavailable(reason: UnavailableReason): BreachedPasswordLookup.Outcome {
  return { status: "unavailable", reason }
}

function outcomeOf(body: string, suffix: string): BreachedPasswordLookup.Outcome {
  if (body.length > MAX_RANGE_BODY_CHARS) return unavailable("malformed")
  const lines = body.split(LINE_BREAK).filter((line) => line.trim().length > 0)
  const entries = lines.map((line) => RANGE_LINE.exec(line.trim()))
  if (entries.length === 0 || entries.some((entry) => entry === null)) return unavailable("malformed")
  const breached = entries.some(
    (entry) => entry !== null && entry[1]?.toUpperCase() === suffix && Number(entry[2] ?? "0") > 0,
  )
  return breached ? { status: "breached" } : { status: "clear" }
}

export namespace BreachedPasswordLookup {
  export const RANGE_ENDPOINT = "https://api.pwnedpasswords.com/range/"
  export const TIMEOUT_MS = 3_000
  export const USER_AGENT = "Ellmgate-Admin-Console-Password-Screen"

  export type Fetch = (input: string, init?: RequestInit) => Promise<Response>

  export interface Log {
    warn(message: string, context: Record<string, unknown>): void
  }

  export type Outcome =
    | { readonly status: "breached" }
    | { readonly status: "clear" }
    | { readonly status: "unavailable"; readonly reason: UnavailableReason }

  export interface QueryOptions {
    readonly fetch?: Fetch
    readonly timeoutMs?: number
  }

  export interface LookupOptions extends QueryOptions {
    readonly mode?: PasswordBreachLookupMode
    readonly log?: Log
  }

  export async function queryRange(password: string, options: QueryOptions = {}): Promise<Outcome> {
    const { prefix, suffix } = sha1Parts(password)
    const send = options.fetch ?? fetch
    try {
      const response = await send(`${RANGE_ENDPOINT}${prefix}`, {
        method: "GET",
        redirect: "error",
        headers: { "Add-Padding": "true", "User-Agent": USER_AGENT },
        signal: AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS),
      })
      if (response.status !== 200) return unavailable("http_status")
      return outcomeOf(await response.text(), suffix)
    } catch (error) {
      return unavailable(isTimeout(error) ? "timeout" : "network")
    }
  }

  export async function isBreached(password: string, options: LookupOptions = {}): Promise<boolean> {
    const mode = options.mode ?? passwordBreachLookupMode(process.env.PASSWORD_BREACH_LOOKUP)
    if (mode !== "hibp") return false
    const outcome = await queryRange(password, options)
    if (outcome.status === "unavailable") {
      const log = options.log ?? logger
      log.warn("Breached password lookup unavailable; accepted on the offline screen", {
        event: "password_screen.breach_lookup_unavailable",
        provider: "hibp",
        reason: outcome.reason,
      })
      return false
    }
    return outcome.status === "breached"
  }
}
