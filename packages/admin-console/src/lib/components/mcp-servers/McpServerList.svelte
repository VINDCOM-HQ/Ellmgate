<script lang="ts">
  import { ListChecks, Loader2, Plus, RefreshCw, Server } from "@lucide/svelte"
  import LoadingSkeleton from "#lib/components/LoadingSkeleton.svelte"
  import EmptyState from "#lib/components/EmptyState.svelte"
  import IntegrationLogo from "#lib/components/IntegrationLogo.svelte"
  import { getMcpServerPresetGroups } from "#lib/mcp-server-presets.ts"
  import { describeMcpServerApproval } from "./mcp-server-approval-display"
  import { describeMcpServerAuthentication } from "./mcp-server-authentication"
  import { describeMcpToolsColumn } from "./mcp-tool-discovery-outcome"
  import type { McpServer } from "./mcp-server-types"

  let {
    servers,
    loading,
    refreshingServerId = null,
    onEdit,
    onToggle,
    onDelete,
    onAddCustom,
    onRefreshTools,
    onOpenAccess,
  }: {
    servers: readonly McpServer[]
    loading: boolean
    refreshingServerId?: string | null
    onEdit: (server: McpServer) => void
    onToggle: (server: McpServer) => void
    onDelete: (id: string) => void
    onAddCustom: () => void
    onRefreshTools: (server: McpServer) => void
    onOpenAccess: (server: McpServer) => void
  } = $props()

  const presetGroups = getMcpServerPresetGroups()

  const presetLogoByName = new Map(
    presetGroups.flatMap((group) =>
      group.presets.map((preset) => [preset.defaults.name.trim().toLowerCase(), preset.logoSrc] as const),
    ),
  )

  function serverLogoSrc(server: McpServer): string | null {
    return presetLogoByName.get(server.name.trim().toLowerCase()) ?? null
  }

  function serverEndpoint(server: McpServer): string {
    return server.url ?? "(no URL)"
  }
</script>

<div class="card overflow-hidden">
  <div class="overflow-x-auto">
  <table class="data-table">
    <thead>
      <tr>
        <th>Server</th>
        <th>Authentication</th>
        <th>Tools</th>
        <th>Status</th>
        <th class="text-right">Actions</th>
      </tr>
    </thead>
    <tbody>
      {#if loading}
        <LoadingSkeleton colspan={5} columns={5} />
      {:else if servers.length === 0}
        <EmptyState icon={Server} colspan={5} title="No MCP servers configured" message="Pick an integration from the Catalog tab, or add a custom connector.">
          <button class="btn-primary whitespace-nowrap" onclick={onAddCustom}>
            <Plus class="h-4 w-4" />
            Add Server
          </button>
        </EmptyState>
      {:else}
        {#each servers as server}
          {@const logoSrc = serverLogoSrc(server)}
          {@const approval = describeMcpServerApproval(server.approvalState)}
          {@const authentication = describeMcpServerAuthentication(server)}
          {@const toolBadges = describeMcpToolsColumn({
            toolCount: server.toolCount,
            discovery: server.discovery,
            credentialMode: server.credentialMode,
          })}
          <tr class="cursor-pointer transition-colors hover:bg-[color-mix(in_srgb,var(--ellmgate-primary)_6%,transparent)]" onclick={() => onEdit(server)}>
            <td>
              <div class="flex items-start gap-3">
                {#if logoSrc}
                  <IntegrationLogo src={logoSrc} class="mt-0.5 h-5 w-5 shrink-0 text-[var(--ellmgate-text-secondary)]" />
                {/if}
                <div class="min-w-0">
                  <div class="font-medium text-[var(--ellmgate-text)]">{server.name}</div>
                  {#if server.description}
                    <div class="text-xs text-[var(--ellmgate-text-secondary)] mt-0.5">{server.description}</div>
                  {/if}
                  <div
                    class="mt-0.5 max-w-[22rem] truncate font-mono text-xs text-[var(--ellmgate-text-secondary)]"
                    title={serverEndpoint(server)}
                  >
                    {serverEndpoint(server)}
                  </div>
                </div>
              </div>
            </td>
            <td>
              <span class="badge whitespace-nowrap {authentication.badgeClass}" title={authentication.title}>
                {authentication.label}
              </span>
              {#if authentication.detail}
                <div
                  class="mt-1 text-xs {authentication.needsAttention
                    ? 'text-[var(--ellmgate-warning)]'
                    : 'text-[var(--ellmgate-text-secondary)]'}"
                  title={authentication.title}
                >
                  {authentication.detail}
                </div>
              {/if}
            </td>
            <td class="p-0" data-testid="mcp-server-tools-cell">
              {#if toolBadges.some((badge) => badge.opensToolAccess)}
                <button
                  type="button"
                  class="flex w-full cursor-pointer flex-wrap items-center gap-1.5 px-5 py-4 text-left"
                  title="See this server's tools, review changed definitions, and choose which tools are offered."
                  onclick={(e) => { e.stopPropagation(); onOpenAccess(server) }}
                >
                  {#each toolBadges as badge (badge.label)}
                    <span class="badge whitespace-nowrap {badge.badgeClass}" title={badge.title}>{badge.label}</span>
                  {/each}
                </button>
              {:else}
                <div class="flex flex-wrap items-center gap-1.5 px-5 py-4">
                  {#each toolBadges as badge (badge.label)}
                    <span class="badge whitespace-nowrap {badge.badgeClass}" title={badge.title}>{badge.label}</span>
                  {/each}
                </div>
              {/if}
            </td>
            <td>
              <div class="flex flex-wrap items-center gap-1.5">
                {#if approval?.togglable === false}
                  <span class="badge whitespace-nowrap {approval.badgeClass}" title={approval.title}>{approval.label}</span>
                {:else}
                  <button
                    class="badge cursor-pointer whitespace-nowrap {server.enabled ? 'badge-green' : 'badge-gray'}"
                    onclick={(e) => { e.stopPropagation(); onToggle(server) }}
                    title="Click to toggle"
                  >
                    {server.enabled ? "Enabled" : "Disabled"}
                  </button>
                  {#if approval}
                    <span class="badge whitespace-nowrap {approval.badgeClass}" title={approval.title}>{approval.label}</span>
                  {/if}
                {/if}
              </div>
            </td>
            <td>
              <div class="flex items-center justify-end gap-1">
                <button
                  class="btn-ghost p-2"
                  disabled={refreshingServerId !== null}
                  aria-label="Refresh now"
                  title="Refresh now. Lists this server's tools immediately. The console also does this on its own."
                  onclick={(e) => { e.stopPropagation(); onRefreshTools(server) }}
                >
                  {#if refreshingServerId === server.id}
                    <Loader2 class="h-4 w-4 animate-spin" />
                  {:else}
                    <RefreshCw class="h-4 w-4" />
                  {/if}
                </button>
                <button
                  class="btn-ghost inline-flex items-center gap-1.5 whitespace-nowrap"
                  title="See this server's tools, review changed definitions, and choose which tools are offered."
                  onclick={(e) => { e.stopPropagation(); onOpenAccess(server) }}
                >
                  <ListChecks class="h-3.5 w-3.5" />
                  Tools and access
                </button>
                <button class="btn-ghost-destructive whitespace-nowrap" onclick={(e) => { e.stopPropagation(); onDelete(server.id) }}>Delete</button>
              </div>
            </td>
          </tr>
        {/each}
      {/if}
    </tbody>
  </table>
  </div>
</div>
