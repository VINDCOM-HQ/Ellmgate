import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import { useLocale } from "@/context/locale/locale"
import { useHost } from "@/context/host/host-bridge"
import { linkBlockedMessageKey, type LinkOpenOutcome } from "@/utils/open-link"

export function useLinkOpener(): (url: string) => void {
  const host = useHost()
  const i18n = useLocale()

  const report = (outcome: LinkOpenOutcome) => {
    if (outcome.kind === "opened") return
    showToast({ tone: "error", title: i18n.t(linkBlockedMessageKey(outcome.reason)) })
  }

  return (url: string) => void host.openLink(url).then(report)
}
