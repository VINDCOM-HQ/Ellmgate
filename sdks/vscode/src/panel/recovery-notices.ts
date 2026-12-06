import { zClaimRecoveryNoticesResponse } from "@ellmgate-ai/sdk/engine-zod"
import { engineHeadersWithoutWorkspace, engineUrl, type EngineTarget } from "./engine-v1"

const CLAIMED = 200

export type ClaimAnswer = { readonly status: number; readonly json: () => Promise<unknown> }

export type ClaimRequest = (
  url: string,
  init: { readonly method: "POST"; readonly headers: Record<string, string> },
) => Promise<ClaimAnswer>

export interface RecoveryNoticeHost {
  showWarningMessage(message: string): Thenable<unknown>
}

async function bodyOf(answer: ClaimAnswer): Promise<unknown> {
  try {
    return await answer.json()
  } catch {
    return undefined
  }
}

export function recoveryMessagesOf(status: number, body: unknown): readonly string[] {
  if (status !== CLAIMED) return []
  const parsed = zClaimRecoveryNoticesResponse.safeParse(body)
  if (!parsed.success) return []
  return [...new Set(parsed.data.data.map((notice) => notice.message))]
}

export async function claimRecoveryNotices(
  target: Omit<EngineTarget, "directory">,
  request: ClaimRequest,
): Promise<readonly string[]> {
  try {
    const answer = await request(engineUrl(target, "/recovery-notices/claims"), {
      method: "POST",
      headers: engineHeadersWithoutWorkspace(target, { Accept: "application/json" }),
    })
    return recoveryMessagesOf(answer.status, await bodyOf(answer))
  } catch {
    return []
  }
}

export function showRecoveryNotices(messages: readonly string[], host: RecoveryNoticeHost): number {
  messages.forEach((message) => void host.showWarningMessage(`Ellmgate: ${message}`))
  return messages.length
}
