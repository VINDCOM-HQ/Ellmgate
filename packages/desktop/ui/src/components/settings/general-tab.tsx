import { For, Show, type Component } from "solid-js"
import { useLocale } from "@/context/locale/locale"
import { useHost } from "@/context/host/host-bridge"
import { usePreferences } from "@/context/preferences/preferences"
import { SettingsGroup, SettingsPanel } from "@/components/settings/layout"
import { AppearanceGroup } from "@/components/settings/appearance-group"
import { SoundRow, ToggleRow } from "@/components/settings/setting-rows"
import { DesktopGroup, UpdatesGroup } from "@/components/settings/updates-group"

const SETTER = { agent: "setAgent", permissions: "setPermissions", errors: "setErrors" } as const
const CHANNELS = Object.keys(SETTER) as (keyof typeof SETTER)[]

function NotificationGroup() {
  const { t } = useLocale()
  const { notifications } = usePreferences()
  return (
    <SettingsGroup heading={t("preferences.general.alertsHeading")}>
      <For each={CHANNELS}>
        {(channel) => (
          <ToggleRow
            action={`settings-notifications-${channel}`}
            title={t(`preferences.notify.${channel}.title`)}
            description={t(`preferences.notify.${channel}.description`)}
            checked={notifications[channel]()}
            onChange={(on) => notifications[SETTER[channel]](on)}
          />
        )}
      </For>
    </SettingsGroup>
  )
}

function SoundGroup() {
  const { t } = useLocale()
  const { sounds } = usePreferences()
  return (
    <SettingsGroup heading={t("preferences.general.soundsHeading")}>
      <For each={CHANNELS}>
        {(channel) => (
          <SoundRow
            action={`settings-sounds-${channel}`}
            title={t(`preferences.chime.${channel}.title`)}
            description={t(`preferences.chime.${channel}.description`)}
            value={sounds[channel]()}
            onPick={(id) => sounds[SETTER[channel]](id)}
          />
        )}
      </For>
    </SettingsGroup>
  )
}

export const GeneralTab: Component = () => {
  const { t } = useLocale()
  const host = useHost()
  const hasDesktopControls = () => Boolean(host.setAlwaysOnTop || host.setAutostart)

  return (
    <SettingsPanel heading={t("preferences.page.general")} wide>
      <AppearanceGroup />
      <NotificationGroup />
      <SoundGroup />
      <Show when={hasDesktopControls()}>
        <DesktopGroup />
      </Show>
      <UpdatesGroup />
    </SettingsPanel>
  )
}
