import * as http from "node:http"
import type { AgentOidc } from "@vindcom/platform-core/enterprise-contracts/agent-oidc-provider"

const BIND_HOST = "127.0.0.1"
export const LOOPBACK_PORTS: readonly number[] = [19284, 19285, 19286]
const DEFAULT_PORT = 19284
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000
const SUCCESS_BODY =
  "<!doctype html><html><body><p>Sign-in complete. You can close this tab and return to VS Code.</p></body></html>"

export type LoopbackOidc = Pick<
  AgentOidc.ProviderModule,
  "generateCodeVerifier" | "generateNonce" | "buildAuthUrl" | "exchangeCode" | "verifySignIn"
>

export interface LoopbackDeps {
  openBrowser: (url: string) => Promise<boolean | void>
  resolveRedirect?: (localRedirect: string) => Promise<string>
  onAuthUrl?: (url: string) => void
  signal?: AbortSignal
  timeoutMs?: number
  ports?: readonly number[]
}

export class BrowserOpenFailed extends Error {
  constructor() {
    super("The browser could not be opened for sign-in.")
    this.name = "BrowserOpenFailed"
  }
}

export class RedirectNotForwardable extends Error {
  constructor() {
    super(
      "VS Code could not forward the sign-in port to your browser. Set ellmgate.signInFlow to auto or device to sign in with a code instead.",
    )
    this.name = "RedirectNotForwardable"
  }
}

export class LoopbackPortsBusy extends Error {
  constructor() {
    super("Every local sign-in port (19284 to 19286) is in use. Close other Ellmgate sign-ins and try again.")
    this.name = "LoopbackPortsBusy"
  }
}

export function candidatePorts(configured: number): number[] {
  if (!LOOPBACK_PORTS.includes(configured)) return [configured]
  return [configured, ...LOOPBACK_PORTS.filter((port) => port !== configured)]
}

interface BoundListener {
  port: number
  code: Promise<string>
  stop: () => void
}

function parseRedirect(redirectUri: string): { port: number; path: string } {
  try {
    const parsed = new URL(redirectUri)
    return {
      port: parsed.port ? Number(parsed.port) : DEFAULT_PORT,
      path: parsed.pathname || "/auth/callback",
    }
  } catch {
    return { port: DEFAULT_PORT, path: "/auth/callback" }
  }
}

function isPortUnavailable(error: unknown): boolean {
  const code = typeof error === "object" && error !== null ? (error as { code?: string }).code : undefined
  return code === "EADDRINUSE" || code === "EACCES"
}

function startListener(
  port: number,
  path: string,
  expectedState: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<BoundListener> {
  return new Promise((resolveBind, rejectBind) => {
    let resolveCode!: (code: string) => void
    let rejectCode!: (error: Error) => void
    const code = new Promise<string>((res, rej) => {
      resolveCode = res
      rejectCode = rej
    })

    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", `http://${BIND_HOST}:${port}`)
      if (url.pathname !== path) {
        res.writeHead(404)
        res.end()
        return
      }
      res.writeHead(200, { "Content-Type": "text/html" })
      res.end(SUCCESS_BODY)

      const error = url.searchParams.get("error")
      const returnedState = url.searchParams.get("state")
      const authCode = url.searchParams.get("code")
      if (error) {
        rejectCode(new Error(`Authorization failed: ${error}`))
        return
      }
      if (returnedState !== expectedState) {
        rejectCode(new Error("Authorization state mismatch"))
        return
      }
      if (!authCode) {
        rejectCode(new Error("Authorization code missing"))
        return
      }
      resolveCode(authCode)
    })

    server.once("error", rejectBind)
    server.listen(port, BIND_HOST, () => {
      server.removeListener("error", rejectBind)
      const timer = setTimeout(() => rejectCode(new Error("Authentication timed out")), timeoutMs)
      const onAbort = () => rejectCode(new Error("Authentication cancelled"))
      if (signal?.aborted) {
        onAbort()
      } else {
        signal?.addEventListener("abort", onAbort, { once: true })
      }
      code
        .finally(() => {
          clearTimeout(timer)
          signal?.removeEventListener("abort", onAbort)
        })
        .catch(() => undefined)
      const stop = () => {
        rejectCode(new Error("Sign-in stopped"))
        server.close()
      }
      resolveBind({ port, code, stop })
    })
  })
}

async function bindFirstFree(
  ports: readonly number[],
  path: string,
  state: string,
  timeoutMs: number,
  deps: LoopbackDeps,
): Promise<BoundListener> {
  for (const candidate of ports) {
    try {
      return await startListener(candidate, path, state, timeoutMs, deps.signal)
    } catch (error) {
      if (!isPortUnavailable(error)) throw error
    }
  }
  throw new LoopbackPortsBusy()
}

export async function authenticateLoopback(
  oidc: LoopbackOidc,
  config: AgentOidc.Config,
  deps: LoopbackDeps,
): Promise<AgentOidc.TokenSet> {
  const verifier = oidc.generateCodeVerifier()
  const state = oidc.generateNonce()
  const nonce = oidc.generateNonce()
  const startedAtSecs = Math.floor(Date.now() / 1000)
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const target = parseRedirect(config.redirectUri)

  const listener = await bindFirstFree(deps.ports ?? candidatePorts(target.port), target.path, state, timeoutMs, deps)

  try {
    const localRedirect = `http://${BIND_HOST}:${listener.port}${target.path}`
    const redirectUri = deps.resolveRedirect ? await deps.resolveRedirect(localRedirect) : localRedirect
    const boundConfig: AgentOidc.Config = { ...config, redirectUri }
    const authUrl = await oidc.buildAuthUrl(boundConfig, verifier, state, nonce)
    deps.onAuthUrl?.(authUrl)
    if ((await deps.openBrowser(authUrl)) === false) throw new BrowserOpenFailed()
    const code = await listener.code
    const tokens = await oidc.exchangeCode(boundConfig, code, verifier)
    await oidc.verifySignIn(boundConfig, tokens, { nonce, startedAtSecs })
    return tokens
  } finally {
    listener.stop()
  }
}
