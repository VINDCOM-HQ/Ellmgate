import { For, Show, createMemo, onMount } from "solid-js"
import { createStore } from "solid-js/store"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import { useEngineClient } from "@/context/engine/engine-client"
import { useLocale } from "@/context/locale/locale"
import { useHost } from "@/context/host/host-bridge"
import { retainedMcpAuthorisations, type McpAuthorisationOutcome } from "@/components/mcp/authorisation"
import { startMcpAuthorisation } from "@/components/mcp/start-authorisation"
import { retainedMcpRevocations, type McpRevocationOutcome } from "@/components/mcp/revocation"
import { revokeMcpCredential } from "@/components/mcp/revoke-credential"
import { fetchMcpInventory } from "@/components/mcp/fetch-inventory"
import {
  formatMcpDuration,
  mcpBanner,
  mcpUnattributedTools,
  unreachableMcpInventory,
  type McpBanner,
  type McpInventory,
  type McpInventoryProblem,
} from "@/components/mcp/inventory"
import { mcpServerRowViews, type McpServerRowView } from "@/components/mcp/presentation"
import { AuthoriseBlock, RevokeBlock } from "@/components/mcp/credential-blocks"
import { ServerCard } from "@/components/mcp/server-card"
import { SettingsPanel } from "@/components/settings/layout"

type McpSettingsState = {
  inventory: McpInventory
  loaded: boolean
  busy: boolean
  authorising?: string
  authorisation: Record<string, McpAuthorisationOutcome>
  revoking?: string
  revocation: Record<string, McpRevocationOutcome>
  arming?: string
  expanded: Record<string, boolean>
}

export function ServersTab() {
  const { t } = useLocale()
  const engine = useEngineClient()
  const endpoint = () => ({ baseUrl: engine.url, fetch: engine.fetch })
  const host = useHost()

  const [store, setStore] = createStore<McpSettingsState>({
    inventory: unreachableMcpInventory(),
    loaded: false,
    busy: false,
    authorisation: {},
    revocation: {},
    expanded: {},
  })

  const rows = createMemo(() => mcpServerRowViews(store.inventory))
  const banner = createMemo(() => (store.loaded ? mcpBanner(store.inventory) : undefined))
  const orphans = createMemo(() => mcpUnattributedTools(store.inventory))
  const empty = createMemo(() => store.loaded && rows().length === 0 && store.inventory.plane.kind === "fresh")

  async function refresh() {
    setStore("busy", true)
    const inventory = await fetchMcpInventory(endpoint())
    setStore({
      inventory,
      loaded: true,
      busy: false,
      authorisation: retainedMcpAuthorisations(store.authorisation, inventory),
      revocation: retainedMcpRevocations(store.revocation, inventory),
    })
  }

  onMount(() => void refresh())

  async function authorise(name: string) {
    if (store.authorising) return
    setStore("authorising", name)
    const outcome = await startMcpAuthorisation({
      ...endpoint(),
      serverName: name,
      openLink: async (url) => await host.openLink(url),
    })
    setStore({ authorisation: { ...store.authorisation, [name]: outcome }, authorising: undefined })
    await refresh()
  }

  async function revoke(name: string) {
    if (store.revoking) return
    setStore({ arming: undefined, revoking: name })
    const outcome = await revokeMcpCredential({ ...endpoint(), serverName: name })
    setStore({ revocation: { ...store.revocation, [name]: outcome }, revoking: undefined })
    await refresh()
  }

  function problemText(problem: McpInventoryProblem) {
    switch (problem) {
      case "sign_in_required":
        return t("mcpPanel.banner.problem.signInRequired")
      case "access_refused":
        return t("mcpPanel.banner.problem.accessRefused")
      case "persona_unavailable":
        return t("mcpPanel.banner.problem.personaUnavailable")
      case "gateway_unavailable":
        return t("mcpPanel.banner.problem.gatewayUnavailable")
    }
  }

  function bannerText(value: McpBanner) {
    if (value.kind === "unreachable") return t("mcpPanel.banner.unreachable")
    if (value.kind === "pending") return t("mcpPanel.banner.pending")
    if (value.kind === "problem") return problemText(value.problem)
    if (!value.loaded) return t("mcpPanel.banner.stale.neverLoaded")
    return t("mcpPanel.banner.stale", {
      age: formatMcpDuration(value.ageMs),
      ceiling: formatMcpDuration(value.maxAgeSeconds * 1000),
    })
  }

  const credentialsFor = (row: McpServerRowView) => (
    <>
      <Show when={row.needsAuthorisation}>
        <AuthoriseBlock
          outcome={store.authorisation[row.name]}
          busy={store.authorising === row.name}
          disabled={store.authorising !== undefined}
          onStart={() => void authorise(row.name)}
        />
      </Show>
      <Show when={row.canRevoke}>
        <RevokeBlock
          name={row.name}
          outcome={store.revocation[row.name]}
          busy={store.revoking === row.name}
          disabled={store.revoking !== undefined}
          armed={store.arming === row.name}
          onArm={() => setStore("arming", row.name)}
          onCancel={() => setStore("arming", undefined)}
          onConfirm={() => void revoke(row.name)}
        />
      </Show>
    </>
  )

  return (
    <SettingsPanel
      sticky={false}
      heading={t("preferences.page.mcp")}
      intro={t("mcpPanel.description")}
      actions={
        <Button look="outlined" size="sm" disabled={store.busy} onClick={() => void refresh()}>
          {t("mcpPanel.action.refresh")}
        </Button>
      }
      toolbar={
        <>
          <Show when={banner()}>
            {(value) => (
              <div class="flex items-start gap-2 p-3 rounded-lg border border-border bg-inset">
                <Icon
                  name={value().kind === "stale" || value().kind === "problem" ? "stop" : "help"}
                  size="sm"
                  class="shrink-0 mt-0.5 text-destructive"
                />
                <span class="type-body-sm text-foreground">{bannerText(value())}</span>
              </div>
            )}
          </Show>
          <Show when={store.inventory.generation}>
            <span class="type-body-sm text-subtle-foreground">
              {t("mcpPanel.meta", {
                policyVersion: store.inventory.policyVersion,
                generation: store.inventory.generation,
                governanceMode: store.inventory.governanceMode,
              })}
            </span>
          </Show>
        </>
      }
    >
      <div class="flex flex-col gap-2">
        <Show when={!store.loaded}>
          <span class="type-body text-muted-foreground">
            {t("mcpPanel.reading")}
            {t("shared.state.ellipsis")}
          </span>
        </Show>
        <Show when={empty()}>
          <span class="type-body text-muted-foreground">{t("mcpPanel.noneOffered")}</span>
        </Show>
        <For each={rows()}>
          {(row) => (
            <ServerCard
              row={row}
              expanded={Boolean(store.expanded[row.name])}
              onExpand={() => setStore("expanded", row.name, (open) => !open)}
              signInControls={credentialsFor(row)}
            />
          )}
        </For>
        <Show when={orphans().length > 0}>
          <div class="flex flex-col gap-1 p-3 rounded-lg bg-inset">
            <span class="type-label-sm text-foreground">{t("mcpPanel.tools.unattributed")}</span>
            <For each={orphans()}>
              {(tool) => <span class="truncate type-body-sm text-muted-foreground">{tool.wireName}</span>}
            </For>
          </div>
        </Show>
      </div>
    </SettingsPanel>
  )
}
