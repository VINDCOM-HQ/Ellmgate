import { randomUUID } from "node:crypto"
import { HeaderCheck } from "../case/header-check"
import { type SourceAddress, sourcedFetch } from "./loopback-http"
import { SIGN_IN_LIMIT_DEPS, type SignInLimitDeps, withinSignInLimit } from "./sign-in-limit"

export const OWNER_EMAIL = "conformance.owner@example.com"

export const OWNER_PROBE_PATH = "/api/v1/getting-started"

export type ApiResult = {
  readonly status: number
  readonly body: unknown
  readonly location: string | null
  readonly errorCode: string | null
  readonly headers: HeaderCheck.Seen
}

export type CallOptions = {
  readonly csrf?: boolean
  readonly bearer?: string
  readonly ifMatch?: string
  readonly headers?: Readonly<Record<string, string>>
}

export const ERROR_CODE_HEADER = "x-ellmgate-error-code"

function setCookies(response: Response): [string, string][] {
  return response.headers.getSetCookie().flatMap((line) => {
    const [pair] = line.split(";")
    const index = pair?.indexOf("=") ?? -1
    if (pair === undefined || index <= 0) return []
    return [[pair.slice(0, index).trim(), pair.slice(index + 1).trim()]]
  })
}

async function readBody(response: Response): Promise<unknown> {
  const text = await response.text()
  if (text.length === 0) return null
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

export type CookieJar = Readonly<Record<string, string>>

export type ConsoleClientOptions = {
  readonly cookies?: CookieJar
  readonly onCookies?: (cookies: CookieJar) => void
  readonly limit?: SignInLimitDeps
}

export class ConsoleClient {
  private readonly cookies = new Map<string, string>()

  constructor(
    readonly base: string,
    private readonly source: SourceAddress = null,
    private readonly options: ConsoleClientOptions = {},
  ) {
    for (const [name, value] of Object.entries(options.cookies ?? {})) this.cookies.set(name, value)
  }

  private absorb(response: Response): void {
    const changes = setCookies(response)
    for (const [name, value] of changes) {
      if (value.length === 0) this.cookies.delete(name)
      else this.cookies.set(name, value)
    }
    if (changes.length > 0) this.options.onCookies?.(this.cookieJar())
  }

  cookieJar(): CookieJar {
    return Object.fromEntries(this.cookies)
  }

  private headers(extra: Record<string, string>, options: CallOptions = {}): Headers {
    const headers = new Headers({ Origin: this.base, Accept: "application/json", ...extra })
    if (this.cookies.size > 0)
      headers.set("Cookie", [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "))
    const csrf = this.cookies.get("__csrf")
    if (csrf !== undefined && options.csrf !== false) headers.set("x-csrf-token", csrf)
    if (options.bearer !== undefined) headers.set("Authorization", `Bearer ${options.bearer}`)
    if (options.ifMatch !== undefined) headers.set("If-Match", options.ifMatch)
    for (const [name, value] of Object.entries(options.headers ?? {})) headers.set(name, value)
    return headers
  }

  sessionSecrets(): readonly string[] {
    return [...this.cookies.values()].filter((value) => value.length >= 16)
  }

  async setup(setupCode: string, password: string): Promise<ApiResult> {
    const response = await sourcedFetch(
      `${this.base}/api/v1/setup`,
      {
        method: "POST",
        headers: this.headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({ email: OWNER_EMAIL, password, setupCode }),
      },
      this.source,
    )
    this.absorb(response)
    return {
      status: response.status,
      body: await readBody(response),
      location: null,
      errorCode: null,
      headers: HeaderCheck.collect(response.headers),
    }
  }

  async signIn(password: string): Promise<boolean> {
    return (await this.signInWith(OWNER_EMAIL, password)).status < 300
  }

  async ensureSignedIn(password: string, probePath: string = OWNER_PROBE_PATH): Promise<boolean> {
    if (this.signedIn && (await this.call("GET", probePath)).status === 200) return true
    return this.signIn(password)
  }

  async signInWith(email: string, password: string): Promise<ApiResult> {
    return withinSignInLimit(
      `the console session sign-in of ${email}`,
      async () => {
        const result = await this.call("POST", "/api/v1/browser-sessions", { grant: "password", email, password })
        return { ...result, retryAfter: result.headers["retry-after"] ?? null }
      },
      this.options.limit ?? SIGN_IN_LIMIT_DEPS,
    )
  }

  async call(method: string, path: string, body?: unknown, options: CallOptions = {}): Promise<ApiResult> {
    const hasBody = body !== undefined && method !== "GET" && method !== "DELETE"
    const response = await sourcedFetch(
      `${this.base}${path}`,
      {
        method,
        redirect: "manual",
        headers: this.headers(
          {
            ...(hasBody ? { "Content-Type": "application/json" } : {}),
            ...(method === "POST" ? { "Idempotency-Key": randomUUID() } : {}),
          },
          options,
        ),
        body: hasBody ? JSON.stringify(body) : undefined,
      },
      this.source,
    )
    this.absorb(response)
    const parsed = await readBody(response)
    return {
      status: response.status,
      body: parsed,
      location: response.headers.get("location"),
      errorCode: response.headers.get(ERROR_CODE_HEADER) ?? bodyErrorCode(parsed),
      headers: HeaderCheck.collect(response.headers),
    }
  }

  async action(page: string, name: string, fields: Readonly<Record<string, string>>): Promise<ApiResult> {
    const query =
      page === "/wiki" || page.startsWith("/wiki/") ? new URLSearchParams({ op: name }).toString() : `/${name}`
    const response = await sourcedFetch(
      `${this.base}${page}?${query}`,
      {
        method: "POST",
        redirect: "manual",
        headers: this.headers({ "Content-Type": "application/x-www-form-urlencoded", "x-sveltekit-action": "true" }),
        body: new URLSearchParams(fields).toString(),
      },
      this.source,
    )
    this.absorb(response)
    return {
      status: response.status,
      body: await readBody(response),
      location: null,
      errorCode: null,
      headers: HeaderCheck.collect(response.headers),
    }
  }

  get signedIn(): boolean {
    return this.cookies.has("__session")
  }
}

export function bodyErrorCode(body: unknown): string | null {
  const code = pick(body, "error.code")
  return typeof code === "string" ? code : null
}

export function pick(body: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((value, key) => {
    if (value === null || typeof value !== "object") return undefined
    if (Array.isArray(value)) return value[Number(key)]
    return Object.entries(value).find(([name]) => name === key)?.[1]
  }, body)
}
