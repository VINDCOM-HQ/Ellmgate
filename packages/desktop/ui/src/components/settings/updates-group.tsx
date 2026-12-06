import { Show, createSignal, onMount } from "solid-js"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import { useLocale } from "@/context/locale/locale"
import { useHost } from "@/context/host/host-bridge"
import { usePreferences } from "@/context/preferences/preferences"
import { SettingsGroup, SettingsRow } from "./layout"
import { ToggleRow, useRowCopy } from "./setting-rows"
import { installAndRestart, runUpdateCheck, updateToast } from "./update-check"

export function DesktopGroup() {
  const host = useHost()
  const { desktop } = usePreferences()
  const [autostart, setAutostart] = createSignal(false)

  const refresh = () => {
    void host
      .isAutostartEnabled?.()
      .then(setAutostart)
      .catch(() => undefined)
  }

  const toggleAutostart = (enabled: boolean) => {
    setAutostart(enabled)
    void host.setAutostart?.(enabled).catch(refresh)
  }

  onMount(refresh)

  return (
    <SettingsGroup heading="Desktop">
      <Show when={Boolean(host.setAutostart)}>
        <ToggleRow
          action="settings-desktop-autostart"
          title="Launch at login"
          description="Start Ellmgate automatically when you sign in."
          checked={autostart()}
          onChange={toggleAutostart}
        />
      </Show>
      <Show when={Boolean(host.setAlwaysOnTop)}>
        <ToggleRow
          action="settings-desktop-always-on-top"
          title="Always on top"
          description="Keep the Ellmgate window above other windows."
          checked={desktop.alwaysOnTop()}
          onChange={(enabled) => desktop.setAlwaysOnTop(enabled)}
        />
      </Show>
    </SettingsGroup>
  )
}

export function UpdatesGroup() {
  const copy = useRowCopy()
  const { t } = useLocale()
  const host = useHost()
  const { updates, general } = usePreferences()
  const [busy, setBusy] = createSignal(false)
  const supported = () => Boolean(host.checkUpdate)

  const checkNow = async () => {
    if (!supported()) return
    setBusy(true)
    const outcome = await runUpdateCheck(host)
    setBusy(false)
    const toast = updateToast(outcome, t, () => installAndRestart(host))
    if (toast) showToast(toast)
  }

  return (
    <SettingsGroup heading={t("preferences.general.updatesHeading")}>
      <ToggleRow
        action="settings-updates-startup"
        {...copy("preferences.row.autoCheck")}
        checked={updates.startup()}
        disabled={!supported()}
        onChange={(enabled) => updates.setStartup(enabled)}
      />
      <ToggleRow
        action="settings-release-notes"
        {...copy("preferences.row.whatsNew")}
        checked={general.releaseNotes()}
        onChange={(enabled) => general.setReleaseNotes(enabled)}
      />
      <SettingsRow {...copy("preferences.row.manualCheck")}>
        <Button size="sm" look="outlined" disabled={busy() || !supported()} onClick={() => void checkNow()}>
          {t(busy() ? "preferences.updates.checking" : "preferences.updates.check")}
        </Button>
      </SettingsRow>
    </SettingsGroup>
  )
}
