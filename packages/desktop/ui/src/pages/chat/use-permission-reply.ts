import { createEffect, createSignal, on } from "solid-js"
import type { ApprovalDecision } from "@ellmgate-ai/sdk"
import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import { requestErrorMessage } from "@ellmgate-ai/util/request-error"
import type { useDirectoryClient } from "@/context/engine/directory-client"

export type PermissionVerdict = ApprovalDecision["decision"]

export function createPermissionReply(input: {
  dirClient: ReturnType<typeof useDirectoryClient>
  approvalId: () => string | undefined
  failureTitle: () => string
  unknownErrorText: () => string
}) {
  const [busy, setBusy] = createSignal(false)

  createEffect(on(input.approvalId, () => setBusy(false), { defer: true }))

  const answer = async (decision: PermissionVerdict, message?: string) => {
    const approvalId = input.approvalId()
    if (!approvalId || busy()) return
    setBusy(true)
    try {
      await input.dirClient.client.decideApproval({ approvalId, approvalDecision: { decision, message } })
    } catch (err) {
      showToast({
        tone: "error",
        title: input.failureTitle(),
        description: requestErrorMessage(err, input.unknownErrorText()),
      })
    } finally {
      setBusy(false)
    }
  }

  return { busy, answer }
}
