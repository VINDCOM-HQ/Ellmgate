import type { StackState } from "../stack/state"
import { tlsPaths } from "./tls"

export type FakeName = "mcp" | "web" | "idp"

export function fakeMcpBase(state: StackState): string {
  return `https://127.0.0.1:${state.ports.mcp}`
}

export function fakeWebBase(state: StackState): string {
  return `http://127.0.0.1:${state.ports.web}`
}

export function fakeIdpBase(state: StackState): string {
  return `https://127.0.0.1:${state.ports.idp}`
}

type FakeSpec = { readonly mcp?: unknown; readonly web?: unknown; readonly idp?: unknown }

export function fakeGatewayEnv(
  state: StackState,
  stateDir: string,
  fakes: readonly FakeName[],
): Record<string, string> {
  const tls = fakes.includes("mcp") || fakes.includes("idp")
  const mcp: Record<string, string> = tls ? { GATEWAY_EXTRA_CA_FILE: tlsPaths(stateDir).ca } : {}
  const web: Record<string, string> = fakes.includes("web")
    ? {
        GATEWAY_WEB_SEARCH_URL: fakeWebBase(state),
        GATEWAY_OUTBOUND_PROXY: fakeWebBase(state),
        GATEWAY_OUTBOUND_PROXY_RESOLVES_NAMES: "true",
      }
    : {}
  return { ...mcp, ...web }
}

export function fakesOf(spec: FakeSpec): FakeName[] {
  return [
    ...(spec.mcp === undefined ? [] : ["mcp" as const]),
    ...(spec.web === undefined ? [] : ["web" as const]),
    ...(spec.idp === undefined ? [] : ["idp" as const]),
  ]
}

export function neededFakes(specs: readonly FakeSpec[]): FakeName[] {
  const wanted = new Set(specs.flatMap(fakesOf))
  return (["mcp", "web", "idp"] as const).filter((name) => wanted.has(name))
}
