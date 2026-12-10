import { createEffect, createSignal, on } from "solid-js"
import type { ApprovalDecision } from "@ellmgate-ai/sdk"
import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import { requestErrorMessage } from "@ellmgate-ai/util/request-error"
import type { useDirectoryClient } from "@/context/engine/directory-client"
import { refusalCode } from "@/context/policy/refusal-code"

export type PermissionVerdict = ApprovalDecision["decision"]

const SESSION_APPROVAL_REFUSED = "allow_always_not_permitted"

export function createPermissionReply(input: {
  dirClient: ReturnType<typeof useDirectoryClient>
  approvalId: () => string | undefined
  failureTitle: () => string
  unknownErrorText: () => string
}) {
  const [busy, setBusy] = createSignal(false)
  const [withdrawn, setWithdrawn] = createSignal<ReadonlySet<string>>(new Set())

  createEffect(on(input.approvalId, () => setBusy(false), { defer: true }))

  const withdrawSessionOffer = (approvalId: string) => setWithdrawn((current) => new Set([...current, approvalId]))

  const answer = async (decision: PermissionVerdict, message?: string) => {
    const approvalId = input.approvalId()
    if (!approvalId || busy()) return
    setBusy(true)
    try {
      await input.dirClient.client.decideApproval({ approvalId, approvalDecision: { decision, message } })
    } catch (err) {
      if (decision === "allow_always" && refusalCode(err) === SESSION_APPROVAL_REFUSED) {
        withdrawSessionOffer(approvalId)
        return
      }
      showToast({
        tone: "error",
        title: input.failureTitle(),
        description: requestErrorMessage(err, input.unknownErrorText()),
      })
    } finally {
      setBusy(false)
    }
  }

  return { busy, answer, sessionOfferWithdrawn: (approvalId: string) => withdrawn().has(approvalId) }
}
