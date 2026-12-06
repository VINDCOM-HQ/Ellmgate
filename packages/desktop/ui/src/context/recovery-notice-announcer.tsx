import { onCleanup, onMount, type ParentProps } from "solid-js"
import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import { useEngineClient } from "./engine/engine-client"
import { claimRecoveryToasts } from "./recovery-notices"

function useRecoveryNoticeAnnouncer() {
  const engine = useEngineClient()
  const announce = async () => {
    const toasts = await claimRecoveryToasts(() => engine.client.claimRecoveryNotices())
    toasts.forEach((toast) => showToast(toast))
  }
  onMount(() => void announce())
  onCleanup(engine.reconnected.on(() => void announce()))
}

export function RecoveryNoticeAnnouncer(props: ParentProps) {
  useRecoveryNoticeAnnouncer()
  return <>{props.children}</>
}
