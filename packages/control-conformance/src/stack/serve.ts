import { z } from "zod"
import { parseGrants } from "../activation/entitlement"
import { FakeActivation } from "../activation/server"
import { FakeMcp } from "../fakes/mcp"
import { FakeIdp } from "../fakes/idp"
import { stackNow } from "../fakes/stack-clock"
import { FakeWeb } from "../fakes/web"
import { Upstream } from "../upstream/server"

export const RELAY_TARGETS = { openai: "https://api.openai.com", anthropic: "https://api.anthropic.com" } as const

const Env = z.object({
  CONFORMANCE_SERVE_PORT: z.coerce.number().int().min(1).max(65535),
  CONFORMANCE_CONTROL_TOKEN: z.string().min(32).optional(),
  CONFORMANCE_REPO_ROOT: z.string().min(1).optional(),
  CONFORMANCE_ENTITLEMENT_PRIVATE_KEY: z.string().min(1).optional(),
  CONFORMANCE_ACTIVATION_TENANTS_FILE: z.string().min(1).optional(),
  CONFORMANCE_ENTITLEMENT_GRANTS: z.string().min(1).optional(),
  CONFORMANCE_MCP_SECRET: z.string().min(32).optional(),
  CONFORMANCE_TLS_CERT: z.string().min(1).optional(),
  CONFORMANCE_TLS_KEY: z.string().min(1).optional(),
  CONFORMANCE_CLOCK_OFFSET_FILE: z.string().min(1).optional(),
})

function required<T>(value: T | undefined, name: string): T {
  if (value === undefined) throw new Error(`${name} is required`)
  return value
}

function main(role: string | undefined): void {
  const env = Env.parse(process.env)
  if (role === "upstream" || role === "relay") {
    new Upstream({
      port: env.CONFORMANCE_SERVE_PORT,
      controlToken: required(env.CONFORMANCE_CONTROL_TOKEN, "CONFORMANCE_CONTROL_TOKEN"),
      relay: role === "relay" ? RELAY_TARGETS : null,
    }).start()
    return
  }
  if (role === "activation") {
    new FakeActivation({
      repoRoot: required(env.CONFORMANCE_REPO_ROOT, "CONFORMANCE_REPO_ROOT"),
      port: env.CONFORMANCE_SERVE_PORT,
      privateKeyPem: required(env.CONFORMANCE_ENTITLEMENT_PRIVATE_KEY, "CONFORMANCE_ENTITLEMENT_PRIVATE_KEY"),
      tenantsFile: env.CONFORMANCE_ACTIVATION_TENANTS_FILE ?? null,
      grants: parseGrants(env.CONFORMANCE_ENTITLEMENT_GRANTS),
    }).start()
    return
  }
  if (role === "mcp") {
    new FakeMcp({
      port: env.CONFORMANCE_SERVE_PORT,
      controlToken: required(env.CONFORMANCE_CONTROL_TOKEN, "CONFORMANCE_CONTROL_TOKEN"),
      secret: required(env.CONFORMANCE_MCP_SECRET, "CONFORMANCE_MCP_SECRET"),
      tls: {
        cert: required(env.CONFORMANCE_TLS_CERT, "CONFORMANCE_TLS_CERT"),
        key: required(env.CONFORMANCE_TLS_KEY, "CONFORMANCE_TLS_KEY"),
      },
    }).start()
    return
  }
  if (role === "web") {
    new FakeWeb({
      port: env.CONFORMANCE_SERVE_PORT,
      controlToken: required(env.CONFORMANCE_CONTROL_TOKEN, "CONFORMANCE_CONTROL_TOKEN"),
    }).start()
    return
  }
  if (role === "idp") {
    new FakeIdp(
      {
        port: env.CONFORMANCE_SERVE_PORT,
        controlToken: required(env.CONFORMANCE_CONTROL_TOKEN, "CONFORMANCE_CONTROL_TOKEN"),
        tls: {
          cert: required(env.CONFORMANCE_TLS_CERT, "CONFORMANCE_TLS_CERT"),
          key: required(env.CONFORMANCE_TLS_KEY, "CONFORMANCE_TLS_KEY"),
        },
      },
      stackNow(env.CONFORMANCE_CLOCK_OFFSET_FILE),
    ).start()
    return
  }
  throw new Error("usage: serve.ts upstream|relay|activation|mcp|web|idp [--port <port>]")
}

if (import.meta.main) main(process.argv[2])
