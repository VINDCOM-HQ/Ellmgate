import { createEffect, onCleanup, onMount } from "solid-js"
import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import type { useHost } from "@/context/host/host-bridge"
import type { usePreferences } from "@/context/preferences/preferences"
import type { useLocale } from "@/context/locale/locale"

export const UPDATE_POLL_INTERVAL_MS = 10 * 60 * 1000

type UpdateDeps = {
  hostBridge: ReturnType<typeof useHost>
  preferences: ReturnType<typeof usePreferences>
  i18n: ReturnType<typeof useLocale>
}

export function useUpdatePoller({ hostBridge, preferences, i18n }: UpdateDeps) {
  onMount(() => {
    if (!hostBridge.checkUpdate || !hostBridge.update || !hostBridge.restart) return
    const checkUpdate = () =>
      hostBridge.checkUpdate?.() ?? Promise.resolve({ updateAvailable: false, version: undefined })
    const install = async () => {
      await hostBridge.update?.()
      await hostBridge.restart?.()
    }

    const session = {
      toast: undefined as number | undefined,
      timer: undefined as ReturnType<typeof setInterval> | undefined,
    }

    const announce = (version?: string) => {
      session.toast = showToast({
        sticky: true,
        glyph: "download",
        title: i18n.t("updates.ready.title"),
        description: i18n.t("updates.ready.body", { version: version ?? "" }),
        actions: [
          {
            label: i18n.t("updates.ready.install"),
            onClick: install,
          },
          { label: i18n.t("updates.ready.later"), onClick: "dismiss" },
        ],
      })
    }

    const poll = async () => {
      const result = await checkUpdate().catch(() => ({ updateAvailable: false, version: undefined }))
      if (result.updateAvailable && session.toast === undefined) announce(result.version)
    }

    const stop = () => {
      if (session.timer === undefined) return
      clearInterval(session.timer)
      session.timer = undefined
    }

    createEffect(() => {
      if (!preferences.ready()) return
      if (!preferences.updates.startup()) {
        stop()
        return
      }
      if (session.timer !== undefined) return
      void poll()
      session.timer = setInterval(poll, UPDATE_POLL_INTERVAL_MS)
    })

    onCleanup(stop)
  })
}
