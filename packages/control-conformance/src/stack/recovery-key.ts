import { z } from "zod"
import { DeploymentRecovery } from "@vindcom/platform-core/security/deployment-recovery"
import type { ConsoleClient } from "./console-client"

export const ROTATIONS_PATH = "/api/v1/settings/recovery-key/rotations"

const SetupReply = z.object({ data: z.object({ recovery: DeploymentRecovery.Sheet.nullable() }).passthrough() })

export function sheetFromSetup(body: unknown): string | null {
  const parsed = SetupReply.safeParse(body)
  if (!parsed.success || parsed.data.data.recovery === null) return null
  return JSON.stringify(parsed.data.data.recovery)
}

export function recoveryPrivateKey(stored: string | undefined): string | null {
  if (stored === undefined) return null
  try {
    const parsed = DeploymentRecovery.Sheet.safeParse(JSON.parse(stored))
    return parsed.success ? parsed.data.privateKey : null
  } catch {
    return null
  }
}

export type RotatedRecoveryKey = { readonly kid: string; readonly sheet: string }

export const NO_RECOVERY_KEY =
  "this stack did not keep the recovery key the console returned at first-run setup, so it cannot sign a rotation; run down and up to make a fresh stack"

export async function rotateRecoveryKey(input: {
  readonly client: Pick<ConsoleClient, "call">
  readonly stored: string | undefined
  readonly ownerPassword: string
}): Promise<RotatedRecoveryKey> {
  if (input.stored === undefined) throw new Error(NO_RECOVERY_KEY)
  const current = await DeploymentRecovery.parseSheet(input.stored)
  if (!current.ok) throw new Error(`the stack's recovery key does not parse (${current.reason})`)
  const { sheet, link } = await DeploymentRecovery.rotate(current.sheet)
  const reply = await input.client.call("POST", ROTATIONS_PATH, { rotation: link, password: input.ownerPassword })
  if (reply.status !== 200)
    throw new Error(`the console refused the signed recovery key rotation (${reply.status} ${reply.errorCode ?? ""})`)
  return { kid: sheet.kid, sheet: JSON.stringify(sheet) }
}
