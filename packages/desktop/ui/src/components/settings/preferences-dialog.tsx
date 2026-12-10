import { For, Show, type Component, type JSX } from "solid-js"
import { Dynamic } from "solid-js/web"
import { Dialog as Kobalte } from "@kobalte/core/dialog"
import { Dialog } from "@ellmgate-ai/ui/overlays/dialog"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { GlyphButton } from "@ellmgate-ai/ui/controls/glyph-button"
import { Tabs } from "@ellmgate-ai/ui/controls/tabs"
import { useLocale } from "@/context/locale/locale"
import { useHost } from "@/context/host/host-bridge"
import { GeneralTab } from "./general-tab"
import { ShortcutsTab } from "./shortcuts-tab"
import { ServersTab } from "./servers-tab"
import { ModelsTab } from "./models-tab"

export type SettingsTab = "general" | "shortcuts" | "device" | "models" | "mcp"

type IconKey = Parameters<typeof Icon>[0]["name"]

type TabSpec = { value: SettingsTab; icon: IconKey; label: () => string; panel: Component }

function TabGroup(props: { title: string; tabs: readonly TabSpec[]; extra?: JSX.Element }) {
  return (
    <div class="flex flex-col gap-1.5">
      <Tabs.SectionTitle>{props.title}</Tabs.SectionTitle>
      <div class="flex flex-col gap-1.5 w-full">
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

  const clientTabs: TabSpec[] = [
    { value: "general", icon: "sliders", label: () => i18n.t("preferences.page.general"), panel: GeneralTab },
    { value: "shortcuts", icon: "keyboard", label: () => i18n.t("preferences.page.keys"), panel: ShortcutsTab },
  ]
  const serverTabs: TabSpec[] = [
    { value: "models", icon: "models", label: () => i18n.t("preferences.page.models"), panel: ModelsTab },
    { value: "mcp", icon: "mcp", label: () => i18n.t("preferences.page.mcp"), panel: ServersTab },
  ]

  return (
    <Dialog size="xl" transition class="h-full">
      <Kobalte.CloseButton
        as={GlyphButton}
        glyph="close"
        look="quiet"
        class="absolute top-4 right-4 z-20"
        aria-label={i18n.t("shared.btn.close")}
      />
      <Tabs
        orientation="vertical"
        look="settings"
        class="h-full settings-dialog"
        defaultValue={props.defaultTab ?? "general"}
      >
        <Tabs.List>
          <nav class="flex flex-col justify-between w-full h-full">
            <div class="flex flex-col gap-3 w-full pt-3">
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
          </nav>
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
