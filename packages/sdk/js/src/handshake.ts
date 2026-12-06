import { z } from "zod"
import { ENGINE_API_REVISION, ENGINE_API_VERSION, PRODUCT_VERSION } from "./generated/contract.gen.js"

export const CLIENT_HEADER = "x-ellmgate-client"
export const WORKSPACE_HEADER = "x-ellmgate-workspace"

export const HANDSHAKE_REFUSAL_STATUS = 409

export const HANDSHAKE_CODES = ["client_api_unsupported", "engine_update_required"] as const
export type HandshakeCode = (typeof HANDSHAKE_CODES)[number]

export function isHandshakeCode(code: string): code is HandshakeCode {
  return (HANDSHAKE_CODES as readonly string[]).includes(code)
}

export const EngineClientType = z.enum(["tui", "desktop", "vscode", "bot"])
export type EngineClientType = z.infer<typeof EngineClientType>

export const EngineClientIdentity = z.strictObject({
  type: EngineClientType,
  version: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9.+-]+$/),
})
export type EngineClientIdentity = z.infer<typeof EngineClientIdentity>

export const DEFAULT_CLIENT: EngineClientIdentity = { type: "desktop", version: PRODUCT_VERSION }

export function clientHeaderValue(identity: EngineClientIdentity = DEFAULT_CLIENT): string {
  const parsed = EngineClientIdentity.parse(identity)
  return `${parsed.type}/${parsed.version}; api=${ENGINE_API_VERSION}; rev=${ENGINE_API_REVISION}`
}

export function workspaceHeaderValue(workspace: string): string {
  if (workspace.length === 0) throw new Error("the workspace path is empty")
  return encodeURIComponent(workspace)
}
