import { z } from "zod"
import { ENGINE_API_REVISION, ENGINE_API_VERSION } from "@ellmgate-ai/sdk/contract"
import { zGetSystemVersionResponse } from "@ellmgate-ai/sdk/engine-zod"
import { HANDSHAKE_REFUSAL_STATUS } from "@ellmgate-ai/sdk/handshake"
import { engineHeadersWithoutWorkspace, engineUrl, refusalOf, type EngineTarget } from "./engine-v1"

export const UPDATE_EXTENSION_TEXT = "Update the Ellmgate extension"
export const UPDATE_ENGINE_TEXT = "Update Ellmgate on this device"

const VersionInfo = zGetSystemVersionResponse.shape.data

const VersionReply = z.object({
  data: VersionInfo.extend({ api: VersionInfo.shape.api.extend({ version: z.int().gte(1) }) }),
})

const NOT_FOUND = 404

export type ProbeAnswer = { readonly status: number; readonly json: () => Promise<unknown> }

export type ProbeRequest = (url: string, headers: Record<string, string>) => Promise<ProbeAnswer>

export type ProbeOutcome =
  | { readonly kind: "ready"; readonly engineVersion: string }
  | { readonly kind: "refused"; readonly message: string }
  | { readonly kind: "unavailable" }

async function bodyOf(answer: ProbeAnswer): Promise<unknown> {
  try {
    return await answer.json()
  } catch {
    return undefined
  }
}

export function probeOutcome(status: number, body: unknown): ProbeOutcome {
  if (status === HANDSHAKE_REFUSAL_STATUS) {
    const refusal = refusalOf(status, body)
    return {
      kind: "refused",
      message: refusal?.code === "engine_update_required" ? UPDATE_ENGINE_TEXT : UPDATE_EXTENSION_TEXT,
    }
  }
  if (status === NOT_FOUND) return { kind: "refused", message: UPDATE_ENGINE_TEXT }
  if (status !== 200) return { kind: "unavailable" }
  const parsed = VersionReply.safeParse(body)
  if (!parsed.success) return { kind: "unavailable" }
  const { api, version } = parsed.data.data
  if (api.version !== ENGINE_API_VERSION || api.revision < ENGINE_API_REVISION) {
    return { kind: "refused", message: UPDATE_ENGINE_TEXT }
  }
  return { kind: "ready", engineVersion: version }
}

export async function probeEngine(
  target: Omit<EngineTarget, "directory">,
  request: ProbeRequest,
): Promise<ProbeOutcome> {
  try {
    const answer = await request(
      engineUrl(target, "/system/version"),
      engineHeadersWithoutWorkspace(target, { Accept: "application/json" }),
    )
    return probeOutcome(answer.status, await bodyOf(answer))
  } catch {
    return { kind: "unavailable" }
  }
}
