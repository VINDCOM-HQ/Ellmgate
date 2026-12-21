import type { AgentOidc } from "@vindcom/platform-core/enterprise-contracts/agent-oidc-provider"
import {
  authenticateLoopback,
  BrowserOpenFailed,
  LoopbackPortsBusy,
  RedirectNotForwardable,
  type LoopbackOidc,
} from "./oidc-loopback-node"

export type FlowSetting = "auto" | "loopback" | "device"

export const INVALID_SETTING =
  "The ellmgate.signInFlow setting and ELLMGATE_SSO_FLOW must be auto, loopback or device. Sign-in is blocked until it is corrected."

export const DEVICE_REASONS = {
  requested: "Device sign-in was requested in the ellmgate.signInFlow setting.",
  remote: "VS Code is connected to a remote machine, and its sign-in port cannot be forwarded to your browser.",
  ports_busy: "The local sign-in ports are all in use.",
  browser_failed: "The browser could not be opened.",
} as const

export type DeviceReason = keyof typeof DEVICE_REASONS

function reasonText(reason: DeviceReason): string {
  switch (reason) {
    case "requested":
      return DEVICE_REASONS.requested
    case "remote":
      return DEVICE_REASONS.remote
    case "ports_busy":
      return DEVICE_REASONS.ports_busy
    case "browser_failed":
      return DEVICE_REASONS.browser_failed
  }
}

export type SignInOidc = LoopbackOidc & Pick<AgentOidc.ProviderModule, "deviceLogin">

export interface SignInDeps {
  setting: FlowSetting
  oidc: SignInOidc
  openBrowser: (url: string) => Promise<boolean>
  externalRedirect: (localRedirect: string) => Promise<string>
  onDevicePrompt: (prompt: AgentOidc.DevicePrompt) => void
  signal?: AbortSignal
  ports?: readonly number[]
  timeoutMs?: number
}

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "localhost"])

export function parseFlowSetting(raw: unknown): FlowSetting {
  if (raw === undefined || raw === null || raw === "") return "auto"
  if (raw === "auto" || raw === "loopback" || raw === "device") return raw
  throw new Error(INVALID_SETTING)
}

export function resolveFlowSetting(configured: unknown, environment: string | undefined): FlowSetting {
  return configured === undefined ? parseFlowSetting(environment) : parseFlowSetting(configured)
}

function releaseBuild(): boolean {
  return typeof ELLMGATE_RELEASE_BUILD !== "undefined" && ELLMGATE_RELEASE_BUILD === true
}

export function allowsDevelopmentHttpRedirect(release: boolean = releaseBuild()): boolean {
  return !release && process.env.ELLMGATE_ENV === "development" && process.env.NODE_ENV !== "production"
}

export function usableForwardedRedirect(
  localRedirect: string,
  externalRedirect: string,
  release: boolean = releaseBuild(),
): string | null {
  try {
    const local = new URL(localRedirect)
    const external = new URL(externalRedirect)
    const usable =
      external.protocol === local.protocol &&
      (external.protocol === "https:" || (allowsDevelopmentHttpRedirect(release) && external.protocol === "http:")) &&
      LOOPBACK_HOSTS.has(external.hostname) &&
      external.port === local.port &&
      external.pathname === local.pathname &&
      external.username === "" &&
      external.password === ""
    return usable ? `${local.protocol}//127.0.0.1:${local.port}${local.pathname}` : null
  } catch {
    return null
  }
}

function fallbackReason(error: unknown): DeviceReason | null {
  if (error instanceof LoopbackPortsBusy) return "ports_busy"
  if (error instanceof RedirectNotForwardable) return "remote"
  if (error instanceof BrowserOpenFailed) return "browser_failed"
  return null
}

async function forwardedRedirect(deps: SignInDeps, localRedirect: string): Promise<string> {
  const external = await deps.externalRedirect(localRedirect).catch(() => null)
  const usable = external === null ? null : usableForwardedRedirect(localRedirect, external)
  if (!usable) throw new RedirectNotForwardable()
  return usable
}

function deviceSignIn(config: AgentOidc.Config, deps: SignInDeps, reason: DeviceReason): Promise<AgentOidc.TokenSet> {
  return deps.oidc.deviceLogin(config, {
    reason: reasonText(reason),
    onPrompt: deps.onDevicePrompt,
    signal: deps.signal,
  })
}

export async function signIn(config: AgentOidc.Config, deps: SignInDeps): Promise<AgentOidc.TokenSet> {
  if (deps.setting === "device") return deviceSignIn(config, deps, "requested")
  try {
    return await authenticateLoopback(deps.oidc, config, {
      openBrowser: deps.openBrowser,
      resolveRedirect: (local) => forwardedRedirect(deps, local),
      signal: deps.signal,
      timeoutMs: deps.timeoutMs,
      ports: deps.ports,
    })
  } catch (error) {
    const reason = deps.setting === "auto" ? fallbackReason(error) : null
    if (!reason) throw error
    return deviceSignIn(config, deps, reason)
  }
}
