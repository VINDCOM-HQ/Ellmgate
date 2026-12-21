<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { onMount } from "svelte"
  import { confirmDialog } from "#lib/dialogs.svelte.ts"
  import { beforeNavigate, goto } from "$app/navigation"
  import { page } from "$app/state"
  import { allPages } from "#lib/console-pages.ts"
  import IntegrationLogo from "#lib/components/IntegrationLogo.svelte"
  import McpPerUserOauthSection from "./McpPerUserOauthSection.svelte"
  import { AlertTriangle, CheckCircle2, ExternalLink, Loader2, CircleCheck, XCircle } from "@lucide/svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { notifyGettingStartedChanged } from "#lib/getting-started/events.ts"
  import { parseMcpHeadersText } from "#lib/mcp-headers.ts"
  import {
    MCP_CREDENTIAL_MODE_OPTIONS,
    toSelectableMcpCredentialMode,
    type McpSelectableCredentialMode,
  } from "#lib/mcp-credential-modes.ts"
  import {
    getMcpServerPresetById,
    getMcpServerPresetGroups,
    emptyMcpServerForm,
    isMcpServerPresetConfigured,
    presetToMcpServerForm,
    type McpServerFormState,
    type McpServerPreset,
    type McpServerPresetId,
  } from "#lib/mcp-server-presets.ts"
  import {
    namesOfServersUsingMcpOauthClient,
    type McpOauthClientServerLink,
  } from "./mcp-oauth-client-lifecycle"
  import { resolveMcpServerSaveOutcome } from "./mcp-server-save-outcome"
  import McpCallSettingsFields from "./McpCallSettingsFields.svelte"
  import {
    defaultMcpCallSettingsForm,
    mcpCallSettingsFormOf,
    type McpCallSettingsForm,
  } from "./mcp-call-settings-form"
  import {
    MCP_CREDENTIAL_DEFAULT_HEADER,
    MCP_CREDENTIAL_DEFAULT_SCHEME,
    buildMcpServerPayload,
    describeMcpCredentialBlocker,
    isCredentialCleared,
    isCredentialEditorOpen,
    type McpCredentialSelection,
  } from "./mcp-server-form-payload"
  import { McpConnectionTestResult, McpOauthClientSummary, type McpCredentialIntent, type McpServer } from "./mcp-server-types"
  import { readConsoleData } from "#lib/console-fetch.ts"
  import { z } from "zod"

  let { serverId = null }: { serverId?: string | null } = $props()
  let configuredServerNames = $state<string[]>([])
  let serverLinks = $state<McpOauthClientServerLink[]>([])
  let loading = $state(true)
  let loadError = $state("")
  let baseline = $state("")
  beforeNavigate((navigation) => {
    if (navigation.to?.url.pathname === page.url.pathname && navigation.to.url.search === page.url.search && !navigation.willUnload) return
    if (!dirty) return
    navigation.cancel()
    if (navigation.type === "leave") return
    void confirmDialog({ title: "Discard unsaved MCP server settings?", message: "Your server changes have not been saved.", confirmLabel: "Discard changes", variant: "danger" }).then((confirmed) => {
      if (!confirmed || !navigation.to) return
      baseline = snapshot
      void goto(navigation.to.url.href)
    })
  })
  async function loadData() {
    loading = true
    loadError = ""
    try {
      const response = await allPages("/api/v1/mcp-servers")
      if (!response.ok) throw new Error("load")
      const servers: McpServer[] = (await response.json()).data ?? []
      configuredServerNames = servers.map((server) => server.name)
      serverLinks = servers.map((server) => ({ name: server.name, oauthClientId: server.oauthClientId }))
      if (serverId) {
        const existing = servers.find((server) => server.id === serverId)
        if (!existing) throw new Error("missing")
        openExisting(existing)
      } else {
        const presetId = page.url.searchParams.get("preset")
        if (presetId) openPreset(getMcpServerPresetById(presetId as McpServerPresetId))
        else openCustom()
      }
      baseline = snapshot
    } catch {
      loadError = "MCP server settings could not be loaded. Retry before making changes."
    } finally {
      loading = false
    }
  }
  onMount(loadData)
  let section = $state("connection")
  const sections = [{ id: "connection", label: "Connection" }, { id: "authentication", label: "Authentication" }, { id: "settings", label: "Headers & call settings" }, { id: "integrations", label: "Configured integrations" }]

  const WARNING_TOAST_MS = 12000

  let editingId: string | null = $state(null)
  let secretsDirty = $state(false)
  let headersDirty = $state(false)
  let saving = $state(false)
  let testingConnection = $state(false)
  let connectionTestResult = $state<McpConnectionTestResult | null>(null)
  let selectedPresetId: McpServerPresetId | null = $state(null)
  let form: McpServerFormState = $state(emptyMcpServerForm())
  let callSettings: McpCallSettingsForm = $state(defaultMcpCallSettingsForm())

  let credentialMode = $state<McpSelectableCredentialMode>("none")
  let credentialIntent = $state<McpCredentialIntent>("keep")
  let credentialValue = $state("")
  let credentialHeader = $state(MCP_CREDENTIAL_DEFAULT_HEADER)
  let credentialScheme = $state(MCP_CREDENTIAL_DEFAULT_SCHEME)
  let storedCredentialPresent = $state(false)
  let storedCredentialUpdatedAt = $state<string | null>(null)
  let oauthClientId = $state<string | null>(null)
  let oauthClients = $state<readonly McpOauthClientSummary[]>([])
  let oauthClientsLoaded = $state(false)
  let oauthClientsLoading = $state(false)
  let deferredRegistrationMessage = $state<string | null>(null)

  const snapshot = $derived(JSON.stringify({ form, callSettings, credentialMode, credentialIntent, credentialValue, credentialHeader, credentialScheme, oauthClientId, secretsDirty, headersDirty }))
  const dirty = $derived(!loading && !loadError && baseline !== snapshot)

  const oauthLinkedServerNames = $derived(namesOfServersUsingMcpOauthClient(serverLinks, oauthClientId))

  const credentialSelection = $derived<McpCredentialSelection>({
    mode: credentialMode,
    intent: credentialIntent,
    value: credentialValue,
    headerName: credentialHeader,
    scheme: credentialScheme,
    storedCredentialPresent,
    oauthClientId,
  })
  const credentialBlocker = $derived(describeMcpCredentialBlocker(credentialSelection))
  const sharedKeyVisible = $derived(credentialMode === "tenant_shared")
  const perUserOauthVisible = $derived(credentialMode === "per_user_oauth")
  const credentialEditorOpen = $derived(isCredentialEditorOpen(credentialSelection))
  const credentialCleared = $derived(isCredentialCleared(credentialSelection))
  const oauthRegistration = $derived(connectionTestResult?.oauthRegistration ?? null)
  const recommendsPerUserOauth = $derived(
    connectionTestResult?.recommendedCredentialMode === "per_user_oauth" && credentialMode !== "per_user_oauth",
  )
  const credentialModeDescription = $derived(
    MCP_CREDENTIAL_MODE_OPTIONS.find((option) => option.value === credentialMode)?.description ?? "",
  )

  function resetCredentialState() {
    credentialMode = "none"
    credentialIntent = "keep"
    credentialValue = ""
    credentialHeader = MCP_CREDENTIAL_DEFAULT_HEADER
    credentialScheme = MCP_CREDENTIAL_DEFAULT_SCHEME
    storedCredentialPresent = false
    storedCredentialUpdatedAt = null
    oauthClientId = null
  }

  function formatCredentialTimestamp(value: string | null): string {
    if (!value) return ""
    const parsed = new Date(value)
    return Number.isNaN(parsed.getTime()) ? "" : parsed.toLocaleString()
  }

  $effect(() => {
    if (!perUserOauthVisible || oauthClientsLoaded || oauthClientsLoading) return
    void loadOauthClients()
  })

  const presetGroups = getMcpServerPresetGroups()

  function isPresetConfigured(preset: McpServerPreset): boolean {
    return isMcpServerPresetConfigured(preset, configuredServerNames)
  }

  const canTestConnection = $derived(form.url.trim().length > 0)

  function clearConnectionTestResult() {
    connectionTestResult = null
  }

  async function reloadOauthClients() {
    oauthClientsLoaded = false
    await loadOauthClients()
  }

  async function loadOauthClients() {
    oauthClientsLoading = true
    try {
      const response = await consoleFetch("/api/v1/mcp-oauth-clients")
      oauthClients = await readConsoleData(
        response,
        z.array(McpOauthClientSummary),
        "Could not load the registered OAuth applications.",
      )
      oauthClientsLoaded = true
    } catch {
      addToast("Could not load the registered OAuth applications.", "error")
    } finally {
      oauthClientsLoading = false
    }
  }

  function selectCredentialMode(mode: McpSelectableCredentialMode) {
    credentialMode = mode
    credentialIntent = "keep"
    credentialValue = ""
    clearConnectionTestResult()
  }

  export function openCustom() {
    editingId = null
    selectedPresetId = null
    deferredRegistrationMessage = null
    secretsDirty = false
    headersDirty = false
    clearConnectionTestResult()
    resetCredentialState()
    form = emptyMcpServerForm()
    callSettings = defaultMcpCallSettingsForm()
  }

  export function openPreset(preset: McpServerPreset) {
    editingId = null
    selectedPresetId = preset.id
    deferredRegistrationMessage = null
    secretsDirty = false
    headersDirty = false
    clearConnectionTestResult()
    resetCredentialState()
    form = presetToMcpServerForm(preset)
    callSettings = defaultMcpCallSettingsForm()
  }

  export function openExisting(server: McpServer) {
    editingId = server.id
    selectedPresetId = null
    deferredRegistrationMessage = null
    clearConnectionTestResult()
    secretsDirty = false
    headersDirty = false
    credentialMode = toSelectableMcpCredentialMode(server.credentialMode)
    credentialIntent = "keep"
    credentialValue = ""
    credentialHeader = server.tenantCredentialHeader || MCP_CREDENTIAL_DEFAULT_HEADER
    credentialScheme = server.tenantCredentialScheme ?? MCP_CREDENTIAL_DEFAULT_SCHEME
    storedCredentialPresent = server.hasTenantCredential === true
    storedCredentialUpdatedAt = server.tenantCredentialUpdatedAt ?? null
    oauthClientId = server.oauthClientId ?? null
    form = {
      name: server.name,
      description: server.description ?? "",
      type: "remote",
      command: (server.command ?? []).join(" "),
      args: (server.args ?? []).join(" "),
      envText: envToText(server.env ?? {}),
      secretsText: envToText(server.secrets ?? {}),
      headersText: headersToText(server.headers ?? {}),
      url: server.url ?? "",
      enabled: server.enabled,
    }
    callSettings = mcpCallSettingsFormOf(server)
  }

  const activePreset = $derived(
    selectedPresetId ? getMcpServerPresetById(selectedPresetId) : null,
  )

  const pageTitle = $derived(
    editingId
      ? "Edit MCP Server"
      : activePreset
        ? `Add ${activePreset.label} MCP Server`
        : "Add MCP Server",
  )

  function envToText(env: Record<string, string>): string {
    return Object.entries(env).map(([k, v]) => `${k}=${v}`).join("\n")
  }

  function headersToText(headers: Record<string, string>): string {
    return Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join("\n")
  }

  async function handleSave() {
    if (saving || testingConnection) return
    const built = buildMcpServerPayload({
      form,
      credential: credentialSelection,
      editingId,
      secretsDirty,
      headersDirty,
      callSettings,
    })

    if (!built.ok) {
      addToast(built.message, "error")
      return
    }

    saving = true
    try {
      const url = editingId ? `/api/v1/mcp-servers/${editingId}` : "/api/v1/mcp-servers"
      const method = editingId ? "PATCH" : "POST"

      const response = await consoleFetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(built.payload),
      })

      if (!response.ok) {
        const err = await response.json().catch(() => ({ error: "Save failed" }))
        addToast(errorMessageOf(err, "Save failed"), "error")
        return
      }

      const outcome = resolveMcpServerSaveOutcome(await response.json().catch(() => null), { editingId })

      if (outcome.keepFormOpen) {
        editingId = outcome.editingId
        deferredRegistrationMessage = outcome.deferredRegistrationMessage
        secretsDirty = false
        headersDirty = false
        if (outcome.linkedOauthClientId) oauthClientId = outcome.linkedOauthClientId
        baseline = snapshot
        await reloadOauthClients()
        notifyGettingStartedChanged({ source: "task" })
        addToast(outcome.toast.message, outcome.toast.type, WARNING_TOAST_MS)
        return
      }

      baseline = snapshot
      await goto("/mcp-servers")
      notifyGettingStartedChanged({ source: "task" })
      addToast(
        outcome.toast.message,
        outcome.toast.type,
        outcome.toast.type === "warning" ? WARNING_TOAST_MS : undefined,
      )
    } catch {
      addToast("Failed to save MCP server.", "error")
    } finally {
      saving = false
    }
  }

  function buildMcpTestPayload(): Record<string, unknown> {
    if (editingId && !headersDirty) {
      return { serverId: editingId }
    }
    return { type: form.type, url: form.url.trim(), headers: parseMcpHeadersText(form.headersText) }
  }

  async function handleTestConnection() {
    if (!canTestConnection) {
      return
    }

    testingConnection = true
    connectionTestResult = null

    try {
      const response = await consoleFetch("/api/v1/mcp-connection-tests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildMcpTestPayload()),
      })

      const body = await response.json().catch(() => null)
      if (!response.ok) {
        connectionTestResult = {
          success: false,
          status: "error_response",
          reachable: false,
          message: errorMessageOf(body, "Connection test failed."),
        }
        addToast(connectionTestResult.message, "error")
        return
      }

      const parsed = McpConnectionTestResult.safeParse(body?.data)
      connectionTestResult = parsed.success ? parsed.data : unreachableConnectionTest()
      const toastType = connectionTestResult.success
        ? "success"
        : connectionTestResult.status === "auth_required"
          ? "warning"
          : "error"
      addToast(connectionTestResult.message, toastType)
    } catch {
      connectionTestResult = unreachableConnectionTest()
      addToast(connectionTestResult.message, "error")
    } finally {
      testingConnection = false
    }
  }

  function unreachableConnectionTest(): McpConnectionTestResult {
    return {
      success: false,
      status: "unreachable",
      reachable: false,
      message: "Connection test failed. Please try again.",
    }
  }

  function connectionTestHeadline(result: McpConnectionTestResult): string {
    if (result.success) return "Connection successful"
    if (result.status === "auth_required") return "Reachable, authorisation required"
    if (result.reachable) return "Reachable, but the request was refused"
    return "Could not reach the endpoint"
  }
</script>

<svelte:head><title>{pageTitle} - {page.data.branding?.appName ?? "Admin Console"}</title></svelte:head>
<div class="mx-auto w-full max-w-6xl space-y-8 pb-6">
  <header class="space-y-3">
    <nav aria-label="Breadcrumb" class="flex flex-wrap items-center gap-2 text-sm text-[var(--muted-foreground)]"><a href="/mcp-servers" class="underline underline-offset-4">Back</a><span aria-hidden="true">/</span><span aria-current="page">{pageTitle}</span></nav>
    <h1 class="text-2xl font-semibold">{pageTitle}</h1>
    <p class="text-sm text-[var(--muted-foreground)]">Configure the remote connection, authentication and call settings.</p>
    {#if dirty}<p role="status" class="text-sm text-[var(--muted-foreground)]">Unsaved changes</p>{/if}
    {#if editingId}<a href={`/mcp-servers/${encodeURIComponent(editingId)}/access`} class="btn-secondary">Tools and access</a>{/if}
  </header>
  {#if loading}<p role="status">Loading MCP server settings…</p>
  {:else if loadError}<div role="alert" class="card space-y-4 p-6"><p>{loadError}</p><button class="btn-secondary" onclick={loadData}>Retry</button><a href="/mcp-servers" class="btn-ghost">Back</a></div>
  {:else}
  <div class="grid items-start gap-8 lg:grid-cols-[14rem_minmax(0,1fr)]">
    <nav aria-label="MCP server configuration sections" class="flex flex-wrap gap-2 lg:sticky lg:top-0 lg:flex-col">
      {#each sections as item}<button type="button" class="rounded-lg border px-4 py-3 text-left text-sm font-medium {section === item.id ? 'border-[var(--primary)] bg-[var(--muted)] text-[var(--primary)]' : 'border-transparent hover:bg-[var(--muted)]'}" aria-pressed={section === item.id} onclick={() => { section = item.id }}>{item.label}</button>{/each}
    </nav>
    <fieldset disabled={saving || testingConnection} class="min-w-0 space-y-6">
      <h2 class="text-xl font-semibold">{sections.find((item) => item.id === section)?.label}</h2>
    <div class="space-y-5" hidden={section !== "connection"}>
      {#if activePreset && !editingId}
        <div class="rounded-lg border border-[var(--ellmgate-border)] bg-[var(--ellmgate-background)] p-4 space-y-3">
          <div class="flex items-center gap-3">
            {#if activePreset.logoSrc}
              <IntegrationLogo src={activePreset.logoSrc} class="h-6 w-6 text-[var(--ellmgate-text)]" />
            {/if}
            <div>
              <div class="text-sm font-semibold text-[var(--ellmgate-text)]">{activePreset.label}</div>
              <p class="text-xs text-[var(--ellmgate-text-secondary)]">{activePreset.description}</p>
            </div>
          </div>
          <ul class="space-y-1.5 text-xs text-[var(--ellmgate-text-secondary)] list-disc list-inside">
            {#each activePreset.setupHints as hint}
              <li>{hint}</li>
            {/each}
          </ul>
          <a
            href={activePreset.docsUrl}
            target="_blank"
            rel="noopener noreferrer"
            class="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--ellmgate-info)] hover:underline"
          >
            Official setup documentation
            <ExternalLink class="h-3.5 w-3.5" />
          </a>
        </div>
      {/if}
      <div class="grid grid-cols-1 gap-4">
        <div>
          <label for="mcp-name" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Name</label>
          <input
            id="mcp-name"
            type="text"
            value={form.name}
            placeholder="e.g. github, filesystem, puppeteer"
            class="input-field"
            oninput={(e) => { form = { ...form, name: e.currentTarget.value } }}
          />
        </div>
      </div>
      <div>
        <label for="mcp-description" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Description (optional)</label>
        <input
          id="mcp-description"
          type="text"
          value={form.description}
          placeholder="Brief description of what this server provides"
          class="input-field"
          oninput={(e) => { form = { ...form, description: e.currentTarget.value } }}
        />
      </div>
      <div>
        <label for="mcp-url" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">URL</label>
        <input
          id="mcp-url"
          type="text"
          value={form.url}
          placeholder="e.g. https://mcp.example.com/mcp"
          class="input-field font-mono"
          oninput={(e) => { form = { ...form, url: e.currentTarget.value } }}
        />
      </div>

      <div class="flex items-center gap-2">
        <input
          type="checkbox"
          checked={form.enabled}
          id="mcp-enabled"
          onchange={() => { form = { ...form, enabled: !form.enabled } }}
        />
        <label for="mcp-enabled" class="text-sm text-[var(--ellmgate-text)]">Enabled</label>
      </div>
    </div>
    <div class="space-y-5" hidden={section !== "authentication"}>
      <div class="rounded-lg border border-[var(--ellmgate-border)] p-4 space-y-3">
        <div>
          <label for="mcp-credential-mode" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">
            Authentication
          </label>
          <select
            id="mcp-credential-mode"
            class="input-field"
            value={credentialMode}
            onchange={(e) => selectCredentialMode(e.currentTarget.value as McpSelectableCredentialMode)}
          >
            {#each MCP_CREDENTIAL_MODE_OPTIONS as option (option.value)}
              <option value={option.value}>{option.label}</option>
            {/each}
          </select>
          <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">{credentialModeDescription}</p>
        </div>

        {#if sharedKeyVisible}
          <div class="space-y-3 border-t border-[var(--ellmgate-border)] pt-3">
            <p class="text-xs text-[var(--ellmgate-text-secondary)]">
              Stored write-only: encrypted at rest under this tenant's key and never returned by the API.
            </p>

            {#if storedCredentialPresent && !credentialEditorOpen}
              <div class="flex flex-wrap items-center gap-3">
                <span class="inline-flex items-center gap-1.5 text-sm text-[var(--ellmgate-text)]">
                  <CircleCheck class="h-4 w-4 text-[var(--ellmgate-success)]" aria-hidden="true" />
                  {credentialCleared ? "Key will be removed on save" : "Key set"}
                </span>
                {#if storedCredentialUpdatedAt && !credentialCleared}
                  <span class="text-xs text-[var(--ellmgate-text-secondary)]">Updated {formatCredentialTimestamp(storedCredentialUpdatedAt)}</span>
                {/if}
                {#if credentialCleared}
                  <button type="button" class="btn-ghost text-xs" onclick={() => { credentialIntent = "keep" }}>Undo</button>
                {:else}
                  <button type="button" class="btn-ghost text-xs" onclick={() => { credentialIntent = "set"; credentialValue = "" }}>Replace</button>
                  <button type="button" class="btn-ghost text-xs" onclick={() => { credentialIntent = "clear"; credentialValue = "" }}>Clear</button>
                {/if}
              </div>
            {:else}
              <div>
                <label for="mcp-credential" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">
                  {storedCredentialPresent ? "New key" : "Key"}
                </label>
                <input
                  id="mcp-credential"
                  type="password"
                  autocomplete="off"
                  spellcheck="false"
                  value={credentialValue}
                  placeholder={storedCredentialPresent ? "Paste the replacement key" : "Paste the API key"}
                  class="input-field font-mono"
                  oninput={(e) => { credentialValue = e.currentTarget.value; clearConnectionTestResult() }}
                />
                {#if storedCredentialPresent}
                  <button type="button" class="btn-ghost mt-2 text-xs" onclick={() => { credentialIntent = "keep"; credentialValue = "" }}>Keep existing key</button>
                {/if}
              </div>
              <div class="grid grid-cols-2 gap-3">
                <div>
                  <label for="mcp-credential-header" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Header</label>
                  <input
                    id="mcp-credential-header"
                    type="text"
                    value={credentialHeader}
                    placeholder={MCP_CREDENTIAL_DEFAULT_HEADER}
                    class="input-field font-mono text-sm"
                    oninput={(e) => { credentialHeader = e.currentTarget.value }}
                  />
                </div>
                <div>
                  <label for="mcp-credential-scheme" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Scheme (blank for none)</label>
                  <input
                    id="mcp-credential-scheme"
                    type="text"
                    value={credentialScheme}
                    placeholder={MCP_CREDENTIAL_DEFAULT_SCHEME}
                    class="input-field font-mono text-sm"
                    oninput={(e) => { credentialScheme = e.currentTarget.value }}
                  />
                </div>
              </div>
            {/if}
          </div>
        {/if}

        {#if perUserOauthVisible}
          <McpPerUserOauthSection
            bind:oauthClientId
            oauthClients={oauthClients}
            loading={oauthClientsLoading}
            registration={oauthRegistration}
            issuerHint={null}
            linkedServerNames={oauthLinkedServerNames}
            onClientsChanged={reloadOauthClients}
          />
        {/if}
      </div>

    </div>
    <div class="space-y-5" hidden={section !== "settings"}>
      <div>
        <label for="mcp-headers" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">
          Additional HTTP headers
          <span class="ml-1 text-xs font-normal text-[var(--ellmgate-text-secondary)]">(optional, non-secret)</span>
        </label>
        <textarea
          id="mcp-headers"
          value={form.headersText}
          placeholder="X-Workspace-Id: acme&#10;X-Api-Version: 2026-01-01"
          rows="3"
          class="input-field font-mono text-sm"
          oninput={(e) => { form = { ...form, headersText: e.currentTarget.value }; headersDirty = true }}
        ></textarea>
        <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">Routing and versioning headers the server needs. Put the credential in the Authentication section above, not here.</p>
      </div>
      <McpCallSettingsFields bind:settings={callSettings} />
    </div>
      {#if connectionTestResult}
        <div
          class="alert {connectionTestResult.success
            ? 'alert-success'
            : connectionTestResult.status === 'auth_required'
              ? 'alert-warning'
              : 'alert-error'}"
          role="status"
        >
          {#if connectionTestResult.success}
            <CheckCircle2 class="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          {:else if connectionTestResult.status === "auth_required"}
            <AlertTriangle class="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          {:else}
            <XCircle class="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          {/if}
          <div class="min-w-0 flex-1 text-[var(--ellmgate-text)]">
            <div class="font-medium">{connectionTestHeadline(connectionTestResult)}</div>
            <p class="mt-1 text-xs">{connectionTestResult.message}</p>
            {#if connectionTestResult.httpStatus}
              <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">HTTP {connectionTestResult.httpStatus}</p>
            {/if}
            {#if recommendsPerUserOauth}
              <button
                type="button"
                class="btn-ghost mt-2 text-xs"
                onclick={() => selectCredentialMode("per_user_oauth")}
              >
                Switch this server to per-user OAuth
              </button>
            {/if}
          </div>
        </div>
      {/if}
      {#if deferredRegistrationMessage}
        <div class="alert alert-warning" role="alert">
          <AlertTriangle class="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <div class="min-w-0 flex-1">
            <div class="font-medium">The OAuth application is not registered with the provider yet</div>
            <p class="mt-1 text-xs">{deferredRegistrationMessage}</p>
          </div>
        </div>
      {/if}
      {#if credentialBlocker}
        <p class="alert alert-warning py-2 text-xs" role="status">
          <AlertTriangle class="h-4 w-4 shrink-0" aria-hidden="true" />
          Paste a shared API key before saving this server.
        </p>
      {/if}
      <div class="space-y-4" hidden={section !== "integrations"} aria-label="Integration configuration status">
        {#each presetGroups as group (group.category.id)}
          <h3 class="text-sm font-semibold">{group.category.label}</h3>
          <div class="grid gap-2 sm:grid-cols-2">
            {#each group.presets as preset (preset.id)}
              <div class="flex items-center gap-2 rounded-lg border border-[var(--border)] p-3"><span class="min-w-0 flex-1 text-sm">{preset.label}</span><span class="text-xs text-[var(--muted-foreground)]">{isPresetConfigured(preset) ? "Configured" : "Not configured"}</span></div>
            {/each}
          </div>
        {/each}
      </div>
    </fieldset>
  </div>
    <div class="mt-6 flex flex-wrap items-center gap-3 rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
      <button
        class="btn-primary"
        onclick={handleSave}
        disabled={saving || testingConnection || !form.name || credentialBlocker !== null}
      >
        {saving ? "Saving..." : editingId ? "Update Server" : "Create Server"}
      </button>
      <button
        class="btn-ghost"
        onclick={handleTestConnection}
        disabled={testingConnection || saving || !canTestConnection}
      >
        {#if testingConnection}
          <Loader2 class="h-4 w-4 animate-spin" />
          Testing...
        {:else}
          Test connection
        {/if}
      </button>
      <button class="btn-ghost" onclick={() => goto("/mcp-servers")} disabled={testingConnection || saving}>Cancel</button>
    </div>
  {/if}
</div>
