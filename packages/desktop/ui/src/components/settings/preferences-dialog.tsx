import { For, Show, type Component, type JSX } from "solid-js"
import { Dynamic } from "solid-js/web"
import { createMediaQuery } from "@solid-primitives/media"
import { Dialog } from "@ellmgate-ai/ui/overlays/dialog"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { Tabs } from "@ellmgate-ai/ui/controls/tabs"
import { useLocale } from "@/context/locale/locale"
import { useHost } from "@/context/host/host-bridge"
import { GeneralTab, NotificationsTab } from "./general-tab"
import { AppearanceTab } from "./appearance-group"
import { ShortcutsTab } from "./shortcuts-tab"
import { ServersTab } from "./servers-tab"
import { ModelsTab } from "./models-tab"
import "./preferences-dialog.css"

export type SettingsTab = "general" | "appearance" | "notifications" | "shortcuts" | "device" | "models" | "mcp"

type IconKey = Parameters<typeof Icon>[0]["name"]

type TabSpec = { value: SettingsTab; icon: IconKey; label: () => string; panel: Component }

function TabGroup(props: { title: string; tabs: readonly TabSpec[]; extra?: JSX.Element }) {
  return (
    <div class="settings-nav-group flex flex-col gap-1.5">
      <Tabs.SectionTitle>{props.title}</Tabs.SectionTitle>
      <div class="settings-nav-items flex flex-col gap-1.5 w-full">
        <For each={props.tabs}>
          {(tab) => (
            <Tabs.Trigger value={tab.value}>
              <Icon name={tab.icon} />
              {tab.label()}
            </Tabs.Trigger>
          )}
        </For>
        {props.extra}
      </div>
    </div>
  )
}

export const PreferencesDialog: Component<{ defaultTab?: SettingsTab }> = (props) => {
  const i18n = useLocale()
  const host = useHost()
  const compact = createMediaQuery("(max-width: 639px)")

  const clientTabs: TabSpec[] = [
    { value: "general", icon: "sliders", label: () => i18n.t("preferences.page.general"), panel: GeneralTab },
    {
      value: "appearance",
      icon: "palette",
      label: () => i18n.t("preferences.general.lookHeading"),
      panel: AppearanceTab,
    },
    {
      value: "notifications",
      icon: "bell",
      label: () => i18n.t("preferences.page.notifications"),
      panel: NotificationsTab,
    },
    { value: "shortcuts", icon: "keyboard", label: () => i18n.t("preferences.page.keys"), panel: ShortcutsTab },
  ]
  const serverTabs: TabSpec[] = [
    { value: "models", icon: "models", label: () => i18n.t("preferences.page.models"), panel: ModelsTab },
    { value: "mcp", icon: "mcp", label: () => i18n.t("preferences.page.mcp"), panel: ServersTab },
  ]

  return (
    <Dialog title={i18n.t("nav.prefs")} size="xl" transition class="h-full settings-modal">
      <Tabs
        orientation={compact() ? "horizontal" : "vertical"}
        look="settings"
        class="h-full settings-dialog"
        defaultValue={props.defaultTab ?? "general"}
      >
        <Tabs.List aria-label={i18n.t("nav.prefs")}>
          <div class="settings-navigation flex flex-col justify-between w-full h-full">
            <div class="settings-nav-sections flex flex-col gap-3 w-full pt-3">
              <TabGroup
                title={i18n.t("preferences.area.app")}
                tabs={clientTabs}
                extra={
                  <Show when={host.deviceEnrollment}>
                    {(device) => (
                      <Tabs.Trigger value="device">
                        <Icon name="server" />
                        {device().title()}
                      </Tabs.Trigger>
                    )}
                  </Show>
                }
              />
              <TabGroup title={i18n.t("preferences.area.server")} tabs={serverTabs} />
            </div>
            <footer class="flex flex-col gap-1 py-1 pl-1 type-label-sm text-muted-foreground">
              <span>{i18n.t("product.desktop")}</span>
              <span class="type-body-sm">v{host.version}</span>
            </footer>
          </div>
        </Tabs.List>
        <For each={[...clientTabs, ...serverTabs]}>
          {(tab) => (
            <Tabs.Content value={tab.value} class="p-0 min-h-0">
              <Dynamic component={tab.panel} />
            </Tabs.Content>
          )}
        </For>
        <Show when={host.deviceEnrollment}>
          {(device) => (
            <Tabs.Content value="device" class="p-0 min-h-0">
              <Dynamic component={device().Panel} />
            </Tabs.Content>
          )}
        </Show>
      </Tabs>
    </Dialog>
  )
}
