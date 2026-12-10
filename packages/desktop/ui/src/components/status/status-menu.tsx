import { For, Show, createMemo } from "solid-js"
import { useNavigate } from "@solidjs/router"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { useModalStack } from "@ellmgate-ai/ui/providers/modal-stack"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { Popover } from "@ellmgate-ai/ui/overlays/popover"
import { Tabs } from "@ellmgate-ai/ui/controls/tabs"
import { useLocale } from "@/context/locale/locale"
import { useHost } from "@/context/host/host-bridge"
import { useEngineConnection } from "@/context/engine/engine-connection"
import { useConversations } from "@/context/conversation/conversation-store"
import { PreferencesDialog } from "@/components/settings/preferences-dialog"
import { mcpHasIssue, mcpOfferedCount, mcpQuickRows } from "@/components/mcp/status-summary"
import { McpPanelRows, PanelFrame } from "@/components/status/panels"
import { ServerList } from "@/components/status/server-list"
import { DeviceReportPanel } from "@/components/status/device-report-panel"
import { useDeviceReport } from "@/components/status/device-report"
import { usePreferredServer, useServerHealth } from "@/components/status/status-hooks"
import { isOverallHealthy, rankServers, withActiveFirst } from "@/components/status/summary"

const TRIGGER_CLASS =
  "w-[75px] h-[24px] gap-2 py-1.5 pl-2 pr-3 rounded-sm border-none shadow-none data-[expanded]:bg-raised-active"
const POPOVER_CLASS = "w-[340px] max-w-[calc(100vw-24px)] overflow-hidden [&_[data-slot=pop-body]]:p-0"
const MANAGE_CLASS =
  "flex items-center gap-1.5 self-start mt-1.5 px-2 py-1 rounded-md type-body-sm text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
const COUNT_CLASS = "min-w-4 px-1.5 rounded-full bg-raised type-label-sm text-muted-foreground tabular-nums"

type TabSpec = { value: string; shown: boolean; label: () => string; count?: () => number }

function TabLabel(props: { tab: TabSpec }) {
  return (
    <span class="flex items-center gap-1.5">
      {props.tab.label()}
      <Show when={(props.tab.count?.() ?? 0) > 0}>
        <span class={COUNT_CLASS}>{props.tab.count?.()}</span>
      </Show>
    </span>
  )
}

function useStatusModel() {
  const synced = useConversations()
  const servers = useEngineConnection()
  const host = useHost()

  const desktop = () => host.platform === "desktop"
  const known = createMemo(() => withActiveFirst(servers.url, servers.list))
  const health = useServerHealth(known)
  const ranked = createMemo(() => rankServers(known(), servers.url, health))
  const mcpRows = createMemo(() => mcpQuickRows(synced.data.mcp))

  const dotClass = createMemo(() => {
    const reachable = servers.healthy()
    const overall = isOverallHealthy({
      desktop: desktop(),
      mcpIssue: mcpHasIssue(mcpRows()),
      serverHealthy: reachable,
    })
    if (overall) return "bg-success"
    return reachable === undefined ? "bg-border" : "bg-destructive"
  })

  return { servers, desktop, health, ranked, mcpRows, dotClass }
}

export function StatusMenu() {
  const { t, locale } = useLocale()
  const deviceReport = useDeviceReport()
  const formatTime = (millis: number) =>
    new Date(millis).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" })
  const go = useNavigate()
  const dialogs = useModalStack()
  const model = useStatusModel()
  const preferred = usePreferredServer()
  const initialTab = () => (model.desktop() ? "mcp" : "servers")

  const tabs = (): TabSpec[] => [
    {
      value: "servers",
      shown: !model.desktop(),
      label: () => t("statusMenu.tab.servers"),
      count: () => model.ranked().length,
    },
    {
      value: "mcp",
      shown: true,
      label: () => t("statusMenu.tab.mcp"),
      count: () => mcpOfferedCount(model.mcpRows()),
    },
    {
      value: "device",
      shown: deviceReport() !== undefined,
      label: () => t("statusMenu.tab.device"),
    },
  ]

  const shownTabs = () => tabs().filter((tab) => tab.shown)

  const pickServer = (url: string) => {
    model.servers.setActive(url)
    go("/")
  }

  return (
    <Popover
      anchorAs={Button}
      anchorProps={{ look: "quiet", class: TRIGGER_CLASS, style: { scale: 1 } }}
      anchor={
        <span class="flex items-center gap-1.5">
          <span class={`size-1.5 rounded-full ${model.dotClass()}`} />
          <span class="type-body-sm text-foreground">{t("statusMenu.button")}</span>
        </span>
      }
      class={POPOVER_CLASS}
      gutter={6}
      placement="bottom-end"
    >
      <Tabs
        aria-label={t("statusMenu.label")}
        class="tabs bg-transparent"
        data-component="tabset"
        data-active={initialTab()}
        defaultValue={initialTab()}
        look="alt"
      >
        <Show
          when={shownTabs().length > 1}
          fallback={
            <header class="flex items-center h-10 px-4 pt-1 type-label text-foreground">
              <For each={shownTabs()}>{(tab) => <TabLabel tab={tab} />}</For>
            </header>
          }
        >
          <Tabs.List data-slot="status-tabs" class="h-10 gap-4 px-4 pt-1 pb-0 border-b-0 bg-transparent">
            <For each={shownTabs()}>
              {(tab) => (
                <Tabs.Trigger value={tab.value} data-slot="status-tab" class="type-body-sm">
                  <TabLabel tab={tab} />
                </Tabs.Trigger>
              )}
            </For>
          </Tabs.List>
        </Show>

        <Show when={!model.desktop()}>
          <Tabs.Content value="servers">
            <PanelFrame>
              <ServerList
                urls={model.ranked()}
                active={model.servers.url}
                preferred={preferred()}
                health={model.health}
                defaultLabel={t("shared.state.default")}
                onPick={pickServer}
              />
            </PanelFrame>
          </Tabs.Content>
        </Show>

        <Tabs.Content value="mcp">
          <PanelFrame
            footer={
              <button
                type="button"
                class={MANAGE_CLASS}
                onClick={() => dialogs.open(() => <PreferencesDialog defaultTab="mcp" />)}
              >
                <Icon name="settings-gear" size="sm" />
                {t("statusMenu.mcpPrefs")}
              </button>
            }
          >
            <McpPanelRows rows={model.mcpRows()} empty={t("statusMenu.mcp.none")} />
          </PanelFrame>
        </Tabs.Content>

        <Show when={deviceReport()}>
          {(view) => (
            <Tabs.Content value="device">
              <PanelFrame>
                <DeviceReportPanel view={view()} t={t} formatTime={formatTime} />
              </PanelFrame>
            </Tabs.Content>
          )}
        </Show>
      </Tabs>
    </Popover>
  )
}
