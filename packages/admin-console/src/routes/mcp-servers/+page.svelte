<script lang="ts">
  import { allPages } from "#lib/console-pages.ts"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import { goto } from "$app/navigation"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { notifyGettingStartedChanged } from "#lib/getting-started/events.ts"
  import Sheet from "#lib/components/Sheet.svelte"
  import {
    getMcpServerPresetById,
    type McpServerPreset,
    type McpServerPresetId,
  } from "#lib/mcp-server-presets.ts"
  import { GATEWAY_ADMIN_GOVERNANCE_COPY } from "#lib/utils/gateway-admin-governance.ts"
  import { Plus, CircleHelp } from "@lucide/svelte"
  import McpServerList from "#lib/components/mcp-servers/McpServerList.svelte"
  import McpServerDetail from "#lib/components/mcp-servers/McpServerDetail.svelte"
  import McpCatalogueBrowser from "#lib/components/mcp-servers/McpCatalogueBrowser.svelte"
  import McpServerAccess from "#lib/components/mcp-servers/McpServerAccess.svelte"
  import { describeMcpToolDiscovery } from "#lib/components/mcp-servers/mcp-tool-discovery-outcome.ts"
  import { describeMcpServerDeletion } from "#lib/components/mcp-servers/mcp-server-deletion-outcome.ts"
  import type { McpServer } from "#lib/components/mcp-servers/mcp-server-types.ts"

  interface McpAllowlistEntry {
    id: string
    capabilityKind: string
    capabilityNameNormalised: string
    isAllowed: boolean
    enabled: boolean
  }

  interface IntegrationKeyOption {
    id: string
    label: string
  }

  const ATTENTION_TOAST_MS = 12000

  let servers: McpServer[] = $state([])
  let activeTab = $state<"configured" | "catalog" | "allowlist">("configured")
  let allowlistEntries = $state<McpAllowlistEntry[]>([])
  let allowlistKeyOptions = $state<IntegrationKeyOption[]>([])
  let allowlistForm = $state({
    integrationAccessKeyId: "",
    capabilityKind: "mcp_tool",
    capabilityName: "",
    isAllowed: true,
    enabled: true,
  })
  let loading = $state(true)
  let refreshingServerId = $state<string | null>(null)
  let observationServer = $state<McpServer | null>(null)
  let observationCredential = $state("")
  let showHelp = $state(false)
  let detailRef: ReturnType<typeof McpServerDetail> | undefined = $state()
  let accessRef: ReturnType<typeof McpServerAccess> | undefined = $state()

  const configuredServerNames = $derived(servers.map((server) => server.name))
  const serverOauthClientLinks = $derived(
    servers.map((server) => ({ name: server.name, oauthClientId: server.oauthClientId })),
  )

  async function loadServers() {
    try {
      const response = await allPages("/api/v1/mcp-servers")
      if (response.ok) {
        const data = await response.json()
        servers = data.data ?? []
      }
    } catch {
    } finally {
      loading = false
    }
  }

  async function handleServerSaved() {
    loading = true
    await loadServers()
  }

  async function loadAllowlistKeyOptions() {
    try {
      const response = await allPages("/api/v1/integration-access-keys")
      if (response.ok) {
        const data = await response.json()
        const rows = Array.isArray(data.data) ? data.data : []
        allowlistKeyOptions = rows.map((row: { id: string; label?: string }) => ({
          id: row.id,
          label: row.label ?? row.id,
        }))
      }
    } catch {
    }
  }

  async function loadAllowlistEntries() {
    if (!allowlistForm.integrationAccessKeyId) {
      allowlistEntries = []
      return
    }
    try {
      const response = await consoleFetch(
        `/api/v1/gateway-mcp-tool-allowlists?integrationAccessKeyId=${encodeURIComponent(allowlistForm.integrationAccessKeyId)}`,
      )
      if (response.ok) {
        const data = await response.json()
        allowlistEntries = data.data ?? []
      }
    } catch {
    }
  }

  async function saveAllowlistEntry() {
    if (!allowlistForm.integrationAccessKeyId || !allowlistForm.capabilityName.trim()) {
      addToast("Integration key and capability name are required.", "error")
      return
    }
    const response = await consoleFetch("/api/v1/gateway-mcp-tool-allowlists", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        integrationAccessKeyId: allowlistForm.integrationAccessKeyId,
        capabilityKind: allowlistForm.capabilityKind,
        capabilityName: allowlistForm.capabilityName,
        isAllowed: allowlistForm.isAllowed,
        enabled: allowlistForm.enabled,
      }),
    })
    if (!response.ok) {
      const body = await response.json().catch(() => ({}))
      addToast(errorMessageOf(body, "Failed to save allowlist entry."), "error")
      return
    }
    addToast("Allowlist entry saved.", "success")
    allowlistForm = { ...allowlistForm, capabilityName: "" }
    await loadAllowlistEntries()
  }

  async function deleteAllowlistEntry(id: string) {
    const response = await consoleFetch(`/api/v1/gateway-mcp-tool-allowlists/${id}`, { method: "DELETE" })
    if (!response.ok) {
      addToast("Failed to delete allowlist entry.", "error")
      return
    }
    addToast("Allowlist entry deleted.", "success")
    await loadAllowlistEntries()
  }

  function isMcpServerPresetId(value: string): value is McpServerPresetId {
    try {
      getMcpServerPresetById(value as McpServerPresetId)
      return true
    } catch {
      return false
    }
  }

  function openPresetFromQuery(presetId: string) {
    if (!isMcpServerPresetId(presetId)) return
    const preset = getMcpServerPresetById(presetId)
    const existing = servers.find(
      (server) => server.name.trim().toLowerCase() === preset.defaults.name.trim().toLowerCase(),
    )
    if (existing) {
      detailRef?.openExisting(existing)
    } else {
      detailRef?.openPreset(preset)
    }
    const url = new URL(page.url.href)
    if (url.searchParams.has("preset")) {
      url.searchParams.delete("preset")
      void goto(`${url.pathname}${url.search}${url.hash}`, {
        replace: true,
        reset: false,
      })
    }
  }

  onMount(async () => {
    await Promise.all([loadServers(), loadAllowlistKeyOptions()])
    const presetId = page.url.searchParams.get("preset")
    if (presetId) {
      openPresetFromQuery(presetId)
    }
  })

  $effect(() => {
    allowlistForm.integrationAccessKeyId
    void loadAllowlistEntries()
  })

  async function handleDelete(id: string) {
    const serverName = servers.find((s) => s.id === id)?.name ?? "This MCP server"
    try {
      const response = await consoleFetch(`/api/v1/mcp-servers/${id}`, {
        method: "DELETE",
      })
      const body = await response.json().catch(() => null)
      const report = describeMcpServerDeletion(serverName, { ok: response.ok, status: response.status, body })
      if (report.deleted) {
        servers = servers.filter((s) => s.id !== id)
        notifyGettingStartedChanged({ source: "task" })
      }
      addToast(report.message, report.tone, report.needsAttention ? ATTENTION_TOAST_MS : undefined)
    } catch {
      addToast(`${serverName} was not deleted. Nothing has changed. Try again.`, "error", ATTENTION_TOAST_MS)
    }
  }

  async function handleToggle(server: McpServer) {
    try {
      const response = await consoleFetch(`/api/v1/mcp-servers/${server.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: !server.enabled }),
      })
      if (response.ok) {
        const saved = (await response.json())?.data as McpServer | undefined
        servers = servers.map((s) =>
          s.id === server.id ? { ...s, enabled: saved?.enabled ?? !s.enabled, approvalState: saved?.approvalState ?? s.approvalState } : s,
        )
      }
    } catch {
      addToast("Failed to toggle MCP server.", "error")
    }
  }

  async function runToolDiscovery(server: McpServer, observerAccessToken: string | null) {
    if (refreshingServerId !== null) return
    refreshingServerId = server.id
    try {
      const response = await consoleFetch(`/api/v1/mcp-servers/${server.id}/discovery`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(observerAccessToken ? { observerAccessToken } : {}),
      })
      const body = await response.json().catch(() => null)
      const report = describeMcpToolDiscovery(server.name, { ok: response.ok, status: response.status, body })
      addToast(report.message, report.tone, report.needsAttention ? ATTENTION_TOAST_MS : undefined)
      observationServer = report.needsObservationCredential ? server : null
      await loadServers()
    } catch {
      addToast(`${server.name} could not be refreshed. Check the endpoint and try again.`, "error", ATTENTION_TOAST_MS)
    } finally {
      refreshingServerId = null
    }
  }

  async function handleRefreshTools(server: McpServer) {
    observationCredential = ""
    await runToolDiscovery(server, null)
  }

  async function submitObservationCredential() {
    const server = observationServer
    const credential = observationCredential.trim()
    if (!server) return
    if (credential.length < 8) {
      addToast("Paste the observation credential before discovering.", "error")
      return
    }
    observationCredential = ""
    await runToolDiscovery(server, credential)
  }

  function dismissObservationCredential() {
    observationServer = null
    observationCredential = ""
  }

  function handleConfigurePreset(preset: McpServerPreset) {
    detailRef?.openPreset(preset)
  }

  function handleOpenAccess(server: McpServer) {
    const sheet = accessRef
    if (!sheet) {
      addToast(`Tools and access for ${server.name} is not ready yet. Try again in a moment.`, "error", ATTENTION_TOAST_MS)
      return
    }
    void sheet.open(server)
  }
</script>

<svelte:head>
  <title>MCP Servers - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <div class="flex items-center justify-between">
    <div>
      <h1 class="text-2xl font-semibold text-[var(--ellmgate-text)]">MCP Servers</h1>
      <p class="mt-1 max-w-3xl text-sm text-[var(--ellmgate-text-secondary)]">
        Configure the Model Context Protocol servers your agents may reach, and govern the tools each one offers. In
        lockdown mode a developer reaches nothing you have not configured here.
      </p>
    </div>
    <div class="flex items-center gap-2">
      <button class="icon-btn order-last" onclick={() => { showHelp = true }} aria-label="Help" title="How to configure MCP servers">
        <CircleHelp class="h-4 w-4" />
      </button>
      <button
        class="btn-primary flex items-center gap-2 whitespace-nowrap order-[900]"
        onclick={() => detailRef?.openCustom()}
      >
        <Plus class="h-4 w-4" />
        Add Server
      </button>
    </div>
  </div>

  <div class="inline-flex rounded-lg border border-[var(--ellmgate-border)] p-0.5 bg-[var(--ellmgate-background)]">
    <button
      type="button"
      class="px-3 py-1.5 text-sm font-medium rounded-md transition-colors {activeTab === 'configured' ? 'bg-[var(--ellmgate-surface)] text-[var(--ellmgate-text)] shadow-sm' : 'text-[var(--ellmgate-text-secondary)] hover:text-[var(--ellmgate-text)]'}"
      onclick={() => { activeTab = 'configured' }}
    >
      Configured servers
    </button>
    <button
      type="button"
      class="px-3 py-1.5 text-sm font-medium rounded-md transition-colors {activeTab === 'catalog' ? 'bg-[var(--ellmgate-surface)] text-[var(--ellmgate-text)] shadow-sm' : 'text-[var(--ellmgate-text-secondary)] hover:text-[var(--ellmgate-text)]'}"
      onclick={() => { activeTab = 'catalog' }}
    >
      Catalog
    </button>
    <button
      type="button"
      class="px-3 py-1.5 text-sm font-medium rounded-md transition-colors {activeTab === 'allowlist' ? 'bg-[var(--ellmgate-surface)] text-[var(--ellmgate-text)] shadow-sm' : 'text-[var(--ellmgate-text-secondary)] hover:text-[var(--ellmgate-text)]'}"
      data-testid="mcp-servers-allowlist-tab"
      onclick={() => { activeTab = 'allowlist' }}
    >
      Tool allowlist
    </button>
  </div>

  {#if activeTab === "allowlist"}
    <div class="space-y-4" data-testid="mcp-servers-allowlist-editor">
      <p class="max-w-3xl text-sm text-[var(--ellmgate-text-secondary)]" data-testid="mcp-servers-allowlist-status">
        {GATEWAY_ADMIN_GOVERNANCE_COPY.mcpAllowlist} Capability names only, never tool arguments or results.
      </p>
      <div class="card p-4 space-y-3">
        <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label for="mcp-allowlist-key" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Integration key</label>
            <select id="mcp-allowlist-key" class="select-field" bind:value={allowlistForm.integrationAccessKeyId}>
              <option value="">Select key...</option>
              {#each allowlistKeyOptions as key}
                <option value={key.id}>{key.label}</option>
              {/each}
            </select>
          </div>
          <div>
            <label for="mcp-allowlist-kind" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Capability kind</label>
            <select id="mcp-allowlist-kind" class="select-field" bind:value={allowlistForm.capabilityKind}>
              <option value="mcp_tool">mcp_tool</option>
              <option value="function_tool">function_tool</option>
            </select>
          </div>
          <div>
            <label for="mcp-allowlist-name" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Capability name</label>
            <input id="mcp-allowlist-name" class="input-field w-full" bind:value={allowlistForm.capabilityName} placeholder="search.docs" />
          </div>
          <div class="flex items-end gap-4">
            <label class="flex items-center gap-2 text-sm">
              <input type="checkbox" bind:checked={allowlistForm.isAllowed} />
              Allowed
            </label>
            <label class="flex items-center gap-2 text-sm">
              <input type="checkbox" bind:checked={allowlistForm.enabled} />
              Enabled
            </label>
          </div>
        </div>
        <button class="btn-primary" type="button" onclick={() => void saveAllowlistEntry()}>Save allowlist entry</button>
      </div>
      <div class="card overflow-hidden">
        <table class="data-table w-full text-left text-sm">
          <thead>
            <tr>
              <th class="px-4 py-3">Kind</th>
              <th class="px-4 py-3">Name</th>
              <th class="px-4 py-3">Allowed</th>
              <th class="px-4 py-3">Enabled</th>
              <th class="px-4 py-3">Actions</th>
            </tr>
          </thead>
          <tbody>
            {#each allowlistEntries as entry}
              <tr>
                <td class="px-4 py-2">{entry.capabilityKind}</td>
                <td class="px-4 py-2 font-mono text-xs">{entry.capabilityNameNormalised}</td>
                <td class="px-4 py-2">{entry.isAllowed ? "yes" : "no"}</td>
                <td class="px-4 py-2">{entry.enabled ? "yes" : "no"}</td>
                <td class="px-4 py-2">
                  <button class="btn-ghost" type="button" onclick={() => void deleteAllowlistEntry(entry.id)}>Delete</button>
                </td>
              </tr>
            {:else}
              <tr>
                <td class="px-4 py-6 text-[var(--ellmgate-text-secondary)]" colspan="5">Select an integration key to view allowlist entries.</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    </div>
  {:else if activeTab === "catalog"}
    <McpCatalogueBrowser configuredServerNames={configuredServerNames} onConfigure={handleConfigurePreset} />
  {/if}

  {#if activeTab === "configured"}
    <McpServerList
      servers={servers}
      loading={loading}
      refreshingServerId={refreshingServerId}
      onEdit={(server) => detailRef?.openExisting(server)}
      onToggle={handleToggle}
      onDelete={handleDelete}
      onAddCustom={() => detailRef?.openCustom()}
      onRefreshTools={(server) => void handleRefreshTools(server)}
      onOpenAccess={handleOpenAccess}
    />
  {/if}
</div>

<McpServerAccess bind:this={accessRef} />

<McpServerDetail
  bind:this={detailRef}
  configuredServerNames={configuredServerNames}
  serverLinks={serverOauthClientLinks}
  onSaved={handleServerSaved}
/>

<Sheet bind:open={showHelp} title="Configuring MCP Servers" width="2xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-6 text-sm text-[var(--ellmgate-text)]">
      <p>
        MCP (Model Context Protocol) servers extend agents with additional tools, resources, and integrations &mdash; databases, APIs, documentation platforms, and more. In enterprise lockdown, only admin-configured servers are available; developers cannot add their own.
      </p>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Popular Integrations</h3>
        <p class="text-[var(--ellmgate-text-secondary)] mb-3">
          Click <strong class="text-[var(--ellmgate-text)]">Add server</strong> to open the integrations drawer, then search or browse by category to start from an official template.
        </p>
        <ul class="space-y-1.5 list-disc list-inside text-[var(--ellmgate-text-secondary)]">
          <li><strong class="text-[var(--ellmgate-text)]">Preset entries</strong> &mdash; open a pre-filled configuration form with setup hints and documentation links. A green <span class="badge badge-green text-[10px]">Configured</span> badge appears when a matching server name already exists.</li>
          <li><strong class="text-[var(--ellmgate-text)]">Custom connector</strong> &mdash; at the bottom of the drawer, to add a remote server without a template.</li>
        </ul>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Column Reference</h3>
        <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
          <table class="w-full text-left text-sm">
            <thead class="bg-[var(--ellmgate-background)]">
              <tr>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)] w-[100px]">Column</th>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Description</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-[var(--ellmgate-border)]">
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Server</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">The name agents see, its optional description, and the endpoint it is reached on. Hover the endpoint to read a long URL in full.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Authentication</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">How this server authenticates: <strong class="text-[var(--ellmgate-text)]">None</strong>, <strong class="text-[var(--ellmgate-text)]">Shared API key</strong>, or <strong class="text-[var(--ellmgate-text)]">Per-user OAuth</strong>. The line beneath says what is configured for that mode: whether a shared key is stored, that a per-user server holds its credentials per person, and any variables, secrets or headers you set.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Tools</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">How many tools are listed, or why none are. Select the count to open <strong class="text-[var(--ellmgate-text)]">Tools and access</strong> for that server. Hover a badge for the reason and for when the console checks next.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Status</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Click the badge to enable or disable without deleting the configuration.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Actions</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">The circular-arrow button is <strong class="text-[var(--ellmgate-text)]">Refresh now</strong>, which lists the server's tools immediately. <strong class="text-[var(--ellmgate-text)]">Tools and access</strong> opens the panel where you govern them, and so does the tool count in the Tools column. Clicking the server name, the endpoint or any empty part of the row opens the server's own form.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Field Reference</h3>
        <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
          <table class="w-full text-left text-sm">
            <thead class="bg-[var(--ellmgate-background)]">
              <tr>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)] w-[120px]">Field</th>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Description</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-[var(--ellmgate-border)]">
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Description</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Optional short label shown under the server name in the table.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Test connection</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">In the add/edit sheet, validates reachability before save. Requires a URL. Results appear inline and as a toast (success, auth required, or error).</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">URL</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Server endpoint (e.g. <code class="text-xs bg-[var(--muted)] px-1 py-0.5 rounded font-mono">https://mcp.example.com/mcp</code>).</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Headers</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">HTTP headers for authentication (e.g. <code class="text-xs bg-[var(--muted)] px-1 py-0.5 rounded font-mono">Authorization: Bearer …</code>). Encrypted at rest.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Secrets and Headers</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-2 text-[var(--ellmgate-text-secondary)]">
          <p>Secrets and headers are encrypted at rest with AES-256-GCM. After saving, values display as masked dots and are never returned in plain text.</p>
          <p>When editing, leave masked values unchanged to preserve existing secrets. Enter new values only when rotating credentials.</p>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Enterprise Lockdown</h3>
        <p class="text-[var(--ellmgate-text-secondary)]">
          Under lockdown, user-configured MCP servers in local config files are blocked. Only servers defined here are delivered to agents via signed enterprise config. Disabling or deleting a server removes it from all agents on the next config sync.
        </p>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">How Developers Experience MCP</h3>
        <ul class="space-y-1.5 text-[var(--ellmgate-text-secondary)] list-disc list-inside">
          <li>Remote servers connect over the network using configured URLs and headers</li>
          <li>MCP tools appear alongside built-in agent tools in conversations</li>
          <li>No developer configuration required &mdash; servers are pushed from the admin console</li>
        </ul>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Troubleshooting</h3>
        <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
          <table class="w-full text-left text-sm">
            <thead class="bg-[var(--ellmgate-background)]">
              <tr>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Symptom</th>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Resolution</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-[var(--ellmgate-border)]">
              <tr>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)] align-top">Server not appearing on agent</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Ensure the server is enabled. Wait for the next config sync (typically within seconds).</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)] align-top">Remote server auth errors</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Check the URL and rotate the Authorization header or API key in the headers field.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)] align-top">Test connection fails</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Verify the URL, network access from the admin console, and credentials. Check headers or tokens. Auth-required responses mean credentials are missing or invalid &mdash; update headers and retest before saving.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="px-6 py-4 flex justify-end"><button class="btn-primary" onclick={() => { showHelp = false }}>Got it</button></div>
  {/snippet}
</Sheet>

{#if observationServer}
  <div class="fixed inset-0 z-50 flex items-center justify-center bg-[color-mix(in_srgb,var(--ellmgate-sidebar)_60%,transparent)] p-4">
    <div class="card w-full max-w-lg p-5 space-y-4" role="dialog" aria-modal="true" aria-labelledby="mcp-observation-title">
      <div>
        <h2 id="mcp-observation-title" class="text-base font-semibold text-[var(--ellmgate-text)]">
          Discover {observationServer.name} with an observation credential
        </h2>
        <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">
          This server signs each user in individually, so the console cannot list its tools on its own. Paste a token you
          are entitled to use for observation. It is used for this one listing and is never stored.
        </p>
      </div>
      <div>
        <label for="mcp-observation-credential" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">
          Observation credential
        </label>
        <input
          id="mcp-observation-credential"
          type="password"
          autocomplete="off"
          class="input-field w-full font-mono text-xs"
          placeholder="Paste an access token"
          bind:value={observationCredential}
        />
      </div>
      <div class="flex justify-end gap-2">
        <button class="btn-secondary" type="button" onclick={dismissObservationCredential}>Cancel</button>
        <button
          class="btn-primary"
          type="button"
          disabled={refreshingServerId !== null}
          onclick={() => void submitObservationCredential()}
        >
          Discover tools
        </button>
      </div>
    </div>
  </div>
{/if}
