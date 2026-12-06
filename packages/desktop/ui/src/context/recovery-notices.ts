import { zRecoveryNoticeList } from "@ellmgate-ai/sdk/engine-zod"

export type RecoveryNoticeToast = { readonly description: string; readonly sticky: true }

export type RecoveryNoticeClaim = () => Promise<{ readonly data?: unknown }>

export function recoveryToastsOf(body: unknown): readonly RecoveryNoticeToast[] {
  const parsed = zRecoveryNoticeList.safeParse(body)
  if (!parsed.success) return []
  const messages = [...new Set(parsed.data.data.map((notice) => notice.message))]
  return messages.map((description) => ({ description, sticky: true }))
}

export async function claimRecoveryToasts(claim: RecoveryNoticeClaim): Promise<readonly RecoveryNoticeToast[]> {
  try {
    const reply = await claim()
    return recoveryToastsOf(reply.data)
  } catch {
    return []
  }
}
