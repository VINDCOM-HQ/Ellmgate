import { developmentTransport } from "@vindcom/platform-core/http/transport-policy"
import z from "zod"
import { OIDC_USER_AGENT } from "./user-agent"

export namespace DeviceAuthorization {
  export const DEVICE_CODE_GRANT = "urn:ietf:params:oauth:grant-type:device_code"
  export const DEFAULT_INTERVAL_SECS = 5
  export const MAX_INTERVAL_SECS = 60
  export const MAX_EXPIRES_IN_SECS = 30 * 60
  export const MAX_URI_LENGTH = 2048
  const SLOW_DOWN_STEP_SECS = 5
  const MAX_ERROR_CODE_LENGTH = 64
  const MAX_REPLY_BYTES = 64 * 1024
  const REQUEST_TIMEOUT_MS = 15_000
  const USER_CODE = /^[A-Za-z0-9 -]{1,64}$/
  const SAFE_ERROR_CODE = /^[a-z_]+$/

  export const MESSAGES = {
    unsupported:
      "Your identity provider does not offer device sign-in. Ask IT to enable the device authorization grant for the Ellmgate agent app, or sign in on a machine with a browser.",
    expired: "The sign-in code expired before it was approved. Start again for a new code.",
    denied: "Sign-in was declined at your identity provider.",
    malformed: "The identity provider's device sign-in reply is not valid",
    unreachable: "Could not reach the identity provider",
    cancelled: "Sign-in cancelled.",
  } as const

  export class Failed extends Error {
    constructor(message: string) {
      super(message)
      this.name = "DeviceSignInFailed"
    }
  }

  export type Authorization = {
    readonly deviceCode: string
    readonly userCode: string
    readonly verificationUri: string
    readonly verificationUriComplete: string | null
    readonly expiresIn: number
    readonly interval: number
  }

  export const DEFAULT_EXPIRES_IN_SECS = 3600

  export const GrantedTokens = z.object({
    access_token: z.string().min(1),
    token_type: z.string().refine((type) => type.toLowerCase() === "bearer"),
    refresh_token: z.string().nullish(),
    id_token: z.string().nullish(),
    expires_in: z.number().int().nonnegative().default(DEFAULT_EXPIRES_IN_SECS),
  })
  export type GrantedTokens = z.infer<typeof GrantedTokens>

  export type Poll =
    | { readonly kind: "granted"; readonly tokens: GrantedTokens }
    | { readonly kind: "pending" | "slow_down" | "expired" | "denied" }

  export interface Pacer {
    nowMs(): number
    pause(ms: number, signal?: AbortSignal): Promise<void>
  }

  export const systemPacer: Pacer = {
    nowMs: () => Date.now(),
    pause: (ms, signal) =>
      new Promise((resolve, reject) => {
        if (signal?.aborted) {
          reject(new Failed(MESSAGES.cancelled))
          return
        }
        const onAbort = () => {
          clearTimeout(timer)
          reject(new Failed(MESSAGES.cancelled))
        }
        const timer = setTimeout(() => {
          signal?.removeEventListener("abort", onAbort)
          resolve()
        }, ms)
        signal?.addEventListener("abort", onAbort, { once: true })
      }),
  }

  const Reply = z.object({
    device_code: z.string().min(1),
    user_code: z.string(),
    verification_uri: z.string().optional(),
    verification_url: z.string().optional(),
    verification_uri_complete: z.string().nullish(),
    verification_url_complete: z.string().nullish(),
    expires_in: z.number().int().positive(),
    interval: z.number().int().nonnegative().nullish(),
  })

  const ErrorReply = z.object({ error: z.string() })

  function isLoopback(url: URL): boolean {
    const host = url.hostname.replace(/^\[|\]$/g, "")
    return host === "localhost" || host === "::1" || /^127(\.\d{1,3}){3}$/.test(host)
  }

  export function secureUrl(raw: string, allowLoopbackHttp = false): URL | null {
    try {
      const url = new URL(raw.trim())
      const secure =
        url.protocol === "https:" ||
        (url.protocol === "http:" && allowLoopbackHttp && developmentTransport() && isLoopback(url))
      return secure && url.hostname !== "" && url.username === "" && url.password === "" ? url : null
    } catch {
      return null
    }
  }

  function verificationAddress(raw: string | undefined | null, allowLoopbackHttp: boolean): URL | null {
    if (!raw || raw.length > MAX_URI_LENGTH) return null
    return secureUrl(raw, allowLoopbackHttp)
  }

  const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high)

  export function parse(body: string, allowLoopbackHttp = false): Authorization {
    const reply = (() => {
      try {
        return Reply.safeParse(JSON.parse(body))
      } catch {
        return null
      }
    })()
    if (!reply?.success || !USER_CODE.test(reply.data.user_code)) throw new Failed(MESSAGES.malformed)
    const document = reply.data
    const base = verificationAddress(document.verification_uri ?? document.verification_url, allowLoopbackHttp)
    if (!base) throw new Failed(MESSAGES.malformed)
    const complete = verificationAddress(
      document.verification_uri_complete ?? document.verification_url_complete,
      allowLoopbackHttp,
    )
    return {
      deviceCode: document.device_code,
      userCode: document.user_code,
      verificationUri: base.toString(),
      verificationUriComplete: complete && complete.origin === base.origin ? complete.toString() : null,
      expiresIn: Math.min(document.expires_in, MAX_EXPIRES_IN_SECS),
      interval: clamp(document.interval ?? DEFAULT_INTERVAL_SECS, 1, MAX_INTERVAL_SECS),
    }
  }

  function safeErrorCode(body: string): string | null {
    try {
      const parsed = ErrorReply.safeParse(JSON.parse(body))
      if (!parsed.success) return null
      const code = parsed.data.error
      return code.length > 0 && code.length <= MAX_ERROR_CODE_LENGTH && SAFE_ERROR_CODE.test(code)
        ? code
        : "unknown_error"
    } catch {
      return null
    }
  }

  export function classifyPoll(status: number, body: string): Poll {
    if (status >= 200 && status < 300) {
      const granted = (() => {
        try {
          return GrantedTokens.safeParse(JSON.parse(body))
        } catch {
          return null
        }
      })()
      if (!granted?.success) throw new Failed(MESSAGES.malformed)
      return { kind: "granted", tokens: granted.data }
    }
    const code = safeErrorCode(body)
    if (code === null) throw new Failed(`Device sign-in failed (${status})`)
    switch (code) {
      case "authorization_pending":
        return { kind: "pending" }
      case "slow_down":
        return { kind: "slow_down" }
      case "expired_token":
        return { kind: "expired" }
      case "access_denied":
        return { kind: "denied" }
      default:
        throw new Failed(`Device sign-in failed: ${code}`)
    }
  }

  async function readCapped(response: Response): Promise<string> {
    const declared = Number(response.headers.get("content-length") ?? "0")
    if (declared > MAX_REPLY_BYTES) throw new Failed(MESSAGES.malformed)
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.byteLength > MAX_REPLY_BYTES) throw new Failed(MESSAGES.malformed)
    return new TextDecoder().decode(bytes)
  }

  async function postForm(
    endpoint: string,
    form: Record<string, string>,
    allowLoopbackHttp: boolean,
    signal?: AbortSignal,
  ): Promise<{ status: number; body: string }> {
    const target = secureUrl(endpoint, allowLoopbackHttp)
    if (!target) throw new Failed(MESSAGES.unreachable)
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    const response = await fetch(target, {
      method: "POST",
      redirect: "error",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        "User-Agent": OIDC_USER_AGENT,
      },
      body: new URLSearchParams(form).toString(),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    }).catch(() => {
      throw new Failed(signal?.aborted ? MESSAGES.cancelled : MESSAGES.unreachable)
    })
    return { status: response.status, body: await readCapped(response) }
  }

  export async function request(
    endpoint: string,
    clientId: string,
    scopes: readonly string[],
    allowLoopbackHttp = false,
    signal?: AbortSignal,
  ): Promise<Authorization> {
    const reply = await postForm(endpoint, { client_id: clientId, scope: scopes.join(" ") }, allowLoopbackHttp, signal)
    if (reply.status < 200 || reply.status >= 300) {
      const code = safeErrorCode(reply.body) ?? String(reply.status)
      throw new Failed(`The identity provider refused device sign-in for this app: ${code}`)
    }
    return parse(reply.body, allowLoopbackHttp)
  }

  export async function poll(
    tokenEndpoint: string,
    clientId: string,
    deviceCode: string,
    allowLoopbackHttp = false,
    signal?: AbortSignal,
  ): Promise<Poll> {
    const form = { grant_type: DEVICE_CODE_GRANT, device_code: deviceCode, client_id: clientId }
    const reply = await postForm(tokenEndpoint, form, allowLoopbackHttp, signal)
    return classifyPoll(reply.status, reply.body)
  }

  export async function awaitGrant(
    tokenEndpoint: string,
    clientId: string,
    authorization: Authorization,
    expiresAtMs: number,
    pacer: Pacer,
    signal?: AbortSignal,
    allowLoopbackHttp = false,
  ): Promise<GrantedTokens> {
    let interval = authorization.interval
    for (;;) {
      await pacer.pause(interval * 1000, signal)
      if (signal?.aborted) throw new Failed(MESSAGES.cancelled)
      if (pacer.nowMs() >= expiresAtMs) throw new Failed(MESSAGES.expired)
      const answer = await poll(tokenEndpoint, clientId, authorization.deviceCode, allowLoopbackHttp, signal)
      switch (answer.kind) {
        case "granted":
          return answer.tokens
        case "pending":
          break
        case "slow_down":
          interval = Math.min(interval + SLOW_DOWN_STEP_SECS, MAX_INTERVAL_SECS)
          break
        case "expired":
          throw new Failed(MESSAGES.expired)
        case "denied":
          throw new Failed(MESSAGES.denied)
      }
    }
  }
}
