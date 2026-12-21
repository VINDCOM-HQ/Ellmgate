import { onCleanup, onMount } from "solid-js"
import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import type { useHost } from "@/context/host/host-bridge"
import type { useLocale } from "@/context/locale/locale"
import { installAndRestart } from "@/utils/install-update"

export const UPDATE_POLL_INTERVAL_MS = 10 * 60 * 1000

type UpdateDeps = {
  hostBridge: ReturnType<typeof useHost>
  i18n: ReturnType<typeof useLocale>
}

export function useUpdatePoller({ hostBridge, i18n }: UpdateDeps) {
  onMount(() => {
    const checkUpdate = hostBridge.checkUpdate
    if (!hostBridge.checksUpdatesAutomatically || !checkUpdate || !hostBridge.update) return
    const session = {
      toast: undefined as number | undefined,
    }

    const announce = (version: string) => {
      session.toast = showToast({
        sticky: true,
        glyph: "download",
        title: i18n.t("updates.ready.title"),
        description: i18n.t("updates.ready.body", { version }),
        actions: [
          {
            label: i18n.t("updates.ready.install"),
            onClick: async () => {
              if (!(await installAndRestart(hostBridge, version))) {
                session.toast = undefined
                showToast({ title: i18n.t("shared.state.requestFailed") })
              }
            },
          },
          { label: i18n.t("updates.ready.later"), onClick: "dismiss" },
        ],
      })
    }

    const poll = async () => {
      if (session.toast !== undefined) return
      const result = await checkUpdate().catch(() => ({ updateAvailable: false, version: undefined }))
      if (result.updateAvailable && result.version && session.toast === undefined) announce(result.version)
    }

    void poll()
    const timer = setInterval(poll, UPDATE_POLL_INTERVAL_MS)
    onCleanup(() => clearInterval(timer))
  })
}
