import { Show, createSignal, onMount } from "solid-js"
import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import { useLocale } from "@/context/locale/locale"
import { useHost } from "@/context/host/host-bridge"
import { usePreferences } from "@/context/preferences/preferences"
import { SettingsGroup } from "./layout"
import { ToggleRow } from "./setting-rows"

function NativeToggleRow(props: {
  action: string
  title: string
  description: string
  read: () => Promise<boolean>
  write: (enabled: boolean) => Promise<void>
  onConfirmed?: (enabled: boolean) => void
}) {
  const { t } = useLocale()
  const [value, setValue] = createSignal<boolean>()
  const [busy, setBusy] = createSignal(false)
  const report = () => showToast({ title: t("shared.state.requestFailed"), description: props.title })

  const refresh = async () => {
    try {
      const current = await props.read()
      setValue(current)
      return current
    } catch {
      setValue(undefined)
      return undefined
    }
  }

  onMount(async () => {
    if ((await refresh()) === undefined) report()
  })

  const change = async (enabled: boolean) => {
    setBusy(true)
    try {
      await props.write(enabled)
      for (let attempt = 0; attempt < 5; attempt++) {
        const confirmed = await refresh()
        if (confirmed === enabled) {
          props.onConfirmed?.(confirmed)
          return
        }
        if (confirmed === undefined) break
        await new Promise<void>((resolve) => setTimeout(resolve, 75))
      }
      report()
    } catch {
      await refresh()
      report()
    } finally {
      setBusy(false)
    }
  }

  return (
    <ToggleRow
      action={props.action}
      title={props.title}
      description={props.description}
      checked={value() === true}
      disabled={busy() || value() === undefined}
      onChange={(enabled) => void change(enabled)}
    />
  )
}

export function DesktopGroup() {
  const host = useHost()
  const { desktop } = usePreferences()
  const autostart =
    host.isAutostartEnabled && host.setAutostart
      ? { read: host.isAutostartEnabled, write: host.setAutostart }
      : undefined
  const alwaysOnTop =
    host.isAlwaysOnTop && host.setAlwaysOnTop ? { read: host.isAlwaysOnTop, write: host.setAlwaysOnTop } : undefined

  return (
    <SettingsGroup heading="Desktop">
      <Show when={autostart} keyed>
        {(methods) => (
          <NativeToggleRow
            {...methods}
            action="settings-desktop-autostart"
            title="Launch at login"
            description="Start Ellmgate automatically when you sign in."
          />
        )}
      </Show>
      <Show when={alwaysOnTop} keyed>
        {(methods) => (
          <NativeToggleRow
            {...methods}
            action="settings-desktop-always-on-top"
            title="Always on top"
            description="Keep the Ellmgate window above other windows."
            onConfirmed={desktop.setAlwaysOnTop}
          />
        )}
      </Show>
    </SettingsGroup>
  )
}
