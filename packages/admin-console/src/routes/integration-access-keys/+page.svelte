<script lang="ts">
  import { allPages } from "#lib/console-pages.ts"
  import IntegrationKeyEditorSheet from "#lib/components/integration-access-keys/IntegrationKeyEditorSheet.svelte"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import IntegrationKeysHelpSheet from "#lib/components/integration-access-keys/IntegrationKeysHelpSheet.svelte"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { integrationKeyFormPayload } from "#lib/integration-access-key-form.ts"
  import type { IntegrationKey, RoleOption, UserOption } from "#lib/components/integration-access-keys/integration-key-types.ts"
  import IntegrationKeyUsage from "#lib/components/IntegrationKeyUsage.svelte"
  import IntegrationConnectionGuide from "#lib/components/IntegrationConnectionGuide.svelte"
  import LoadingSkeleton from "#lib/components/LoadingSkeleton.svelte"
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import Sheet from "#lib/components/Sheet.svelte"
  import SearchInput from "#lib/components/SearchInput.svelte"
  import ConfirmDialog from "#lib/components/ConfirmDialog.svelte"
  import { Plus, CircleHelp, Copy, Check, Filter, BarChart3, DollarSign, Pencil, RotateCw, XCircle } from "@lucide/svelte"
  import {
    countActiveIntegrationKeyFilters,
    defaultIntegrationKeyFilterState,
    filterAndSortIntegrationKeys,
    resolveIntegrationKeyStatus,
    canManageIntegrationKeys,
    integrationKeyActions,
    type IntegrationKeyActions,
    type IntegrationKeyIpFilter,
    type IntegrationKeyModelsFilter,
    type IntegrationKeySortFilter,
    type IntegrationKeyStatusFilter,
  } from "#lib/integration-access-key-filters.ts"

  let { data } = $props()

  const gatewayBaseUrl = $derived(data.gatewayBaseUrl)

  let keys: IntegrationKey[] = $state([])
  let roles: RoleOption[] = $state([])
  let users: UserOption[] = $state([])
  let loading = $state(true)
  let saving = $state(false)
  let sheetOpen = $state(false)
  let plaintextToken = $state<string | null>(null)
  let tokenCopied = $state(false)
  let revokeTarget: IntegrationKey | null = $state(null)
  let usageTarget: IntegrationKey | null = $state(null)
  let rotationOverlapSeconds = $state(1800)
  let rotateTarget: IntegrationKey | null = $state(null)
  let editingKey: IntegrationKey | null = $state(null)
  let expiryChanged = $state(false)
  let tokenAction = $state("created")
  let showHelp = $state(false)
  let showRevokedKeys = $state(false)
  let searchQuery = $state("")
  let statusFilter = $state<IntegrationKeyStatusFilter>("")
  let roleFilter = $state("")
  let assignedUserFilter = $state("")
  let modelsFilter = $state<IntegrationKeyModelsFilter>("")
  let ipAllowlistFilter = $state<IntegrationKeyIpFilter>("")
  let sortBy = $state<IntegrationKeySortFilter>("platform")

  let formLabel = $state("")
  let formAssignedUserId = $state("")
  let formRoleIds = $state<string[]>([])
  let formAllowedModelIds = $state<string[]>([])
  let modelAccess = $state<"selected" | "all">("selected")
  let formIpAllowlist = $state("")
  let formExpiresHours = $state<number | null>(null)
  let formRateLimit = $state<number | null>(null)
  let formSelfRotation = $state(false)
  let formRotationHours = $state<number | null>(null)
  let formMcpServerNames = $state<string[]>([])
  let formAllowClientTools = $state(false)
  let formPlantCanaryTokens = $state(true)

  const roleNameById = $derived(
    Object.fromEntries(roles.map((r) => [r.id, r.name])),
  )

  async function loadData() {
    loading = true
    try {
      const keysUrl = showRevokedKeys
        ? "/api/v1/integration-access-keys?includeRevoked=true"
        : "/api/v1/integration-access-keys"
      const [keysRes, rolesRes, usersRes] = await Promise.all([
        allPages(keysUrl),
        consoleFetch("/api/v1/roles"),
        allPages("/api/v1/users"),
      ])
      if (!keysRes.ok || !rolesRes.ok || !usersRes.ok) {
        addToast("Some integration settings could not be loaded. Refresh before making changes.", "error")
      }
      if (keysRes.ok) {
        const data = await keysRes.json()
        keys = data.data ?? []
      }
      if (rolesRes.ok) {
        const data = await rolesRes.json()
        roles = (data.data ?? []).map((r: { id: string; name: string }) => ({ id: r.id, name: r.name }))
      }
      if (usersRes.ok) {
        const data = await usersRes.json()
        users = (data.data ?? []).filter((u: { enabled: boolean; accountKind?: string }) => u.enabled && u.accountKind !== "integration").map((u: { id: string; email: string; displayName: string }) => ({
          id: u.id,
          email: u.email,
          displayName: u.displayName,
        }))
      }
    } catch {
      addToast("Could not load integration settings. Check your connection.", "error")
    } finally {
      loading = false
    }
  }

  onMount(loadData)

  async function toggleRevokedKeys(): Promise<void> {
    showRevokedKeys = !showRevokedKeys
    await loadData()
  }

  const modelSelectionIncomplete = $derived(modelAccess === "selected" && formAllowedModelIds.length === 0)

  const modelsForSelectedRoles = $derived(
    (data.selectableModels ?? []).filter(
      (model: { allowedRoleIds: string[] }) =>
        model.allowedRoleIds.length === 0 || model.allowedRoleIds.some((id) => formRoleIds.includes(id)),
    ),
  )

  const orphanedModelIds = $derived(
    formAllowedModelIds.filter(
      (ref) => !(data.selectableModels ?? []).some((model: { ref: string }) => model.ref === ref),
    ),
  )

  function toggleModel(ref: string) {
    formAllowedModelIds = formAllowedModelIds.includes(ref)
      ? formAllowedModelIds.filter((entry) => entry !== ref)
      : [...formAllowedModelIds, ref]
  }

  function toggleMcpServer(name: string) {
    formMcpServerNames = formMcpServerNames.includes(name)
      ? formMcpServerNames.filter((entry) => entry !== name)
      : [...formMcpServerNames, name]
  }

  function resetForm() {
    editingKey = null
    expiryChanged = false
    formLabel = ""
    formAssignedUserId = ""
    formRoleIds = []
    formAllowedModelIds = []
    modelAccess = "selected"
    formIpAllowlist = ""
    formExpiresHours = null
    formRateLimit = null
    formSelfRotation = false
    formRotationHours = null
    formMcpServerNames = []
    formAllowClientTools = false
    formPlantCanaryTokens = true
    sheetOpen = false
  }

  function openCreate() {
    resetForm()
    sheetOpen = true
  }

  function openEdit(key: IntegrationKey) {
    resetForm()
    editingKey = key
    formLabel = key.label
    formAssignedUserId = key.assignedUserId ?? ""
    formRoleIds = [...key.roleIds]
    formAllowedModelIds = [...key.allowedModelIds]
    modelAccess = key.allowedModelIds.length > 0 ? "selected" : "all"
    formIpAllowlist = key.ipAllowlist.join("\n")
    formRateLimit = key.rateLimitRpm
    formSelfRotation = key.selfRotationEnabled ?? false
    formRotationHours = key.rotationIntervalHours ?? null
    formMcpServerNames = [...(key.mcpServerNames ?? [])]
    formAllowClientTools = key.allowClientDeclaredTools ?? false
    formPlantCanaryTokens = key.plantCanaryTokens ?? true
    sheetOpen = true
  }

  async function rotateKey(key: IntegrationKey) {
    saving = true
    try {
      const response = await consoleFetch(`/api/v1/integration-access-keys/${key.id}/rotations`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ overlapSeconds: rotationOverlapSeconds }) })
      if (!response.ok) {
        addToast("Failed to rotate key", "error")
        return
      }
      const result = await response.json()
      tokenAction = "rotated"
      tokenCopied = false
      plaintextToken = result.data.plaintextToken
      await loadData()
      addToast("Key rotated. Update the external application with the new secret.", "success")
    } catch {
      addToast("Could not rotate key. Check your connection.", "error")
    } finally {
      saving = false
    }
  }

  function toggleRole(roleId: string) {
    formRoleIds = formRoleIds.includes(roleId)
      ? formRoleIds.filter((id) => id !== roleId)
      : [...formRoleIds, roleId]
  }

  function formatRoleNames(roleIds: string[]): string {
    if (roleIds.length === 0) return "None"
    const names = roleIds.map((id) => roleNameById[id] ?? id.slice(0, 8))
    if (names.length <= 2) return names.join(", ")
    return `${names.slice(0, 2).join(", ")} +${names.length - 2}`
  }

  function formatModels(models: string[]): string {
    if (models.length === 0) return "All allowed"
    if (models.length === 1) return models[0]!
    return `${models.length} models`
  }

  function formatIpAllowlist(entries: string[]): string {
    if (entries.length === 0) return "All"
    if (entries.length === 1) return entries[0]!
    return `${entries[0]} +${entries.length - 1}`
  }

  const canManage = $derived(canManageIntegrationKeys(page.data.permissionFlags))

  function keyStatus(key: IntegrationKey): { label: string; class: string; actions: IntegrationKeyActions } {
    const status = resolveIntegrationKeyStatus(key)
    const actions = integrationKeyActions(status, canManage)
    if (status === "revoked") return { label: "Revoked", class: "badge-gray", actions }
    if (status === "expired") return { label: "Expired", class: "badge-amber", actions }
    return { label: "Active", class: "badge-green", actions }
  }

  const filteredKeys = $derived(
    filterAndSortIntegrationKeys(
      keys,
      {
        searchQuery,
        statusFilter,
        roleFilter,
        assignedUserFilter,
        modelsFilter,
        ipAllowlistFilter,
        sortBy,
      },
      { roleNameById },
    ),
  )

  const activeFilterCount = $derived(
    countActiveIntegrationKeyFilters({
      searchQuery,
      statusFilter,
      roleFilter,
      assignedUserFilter,
      modelsFilter,
      ipAllowlistFilter,
      sortBy,
    }),
  )

  function clearFilters(): void {
    const defaults = defaultIntegrationKeyFilterState()
    searchQuery = defaults.searchQuery
    statusFilter = defaults.statusFilter
    roleFilter = defaults.roleFilter
    assignedUserFilter = defaults.assignedUserFilter
    modelsFilter = defaults.modelsFilter
    ipAllowlistFilter = defaults.ipAllowlistFilter
    sortBy = defaults.sortBy
  }

  async function saveKey() {
    if (!formLabel.trim() || formRoleIds.length === 0 || modelSelectionIncomplete) {
      addToast("Platform, an assigned user for new keys, and at least one role are required", "error")
      return
    }
    saving = true
    try {
      const payload = integrationKeyFormPayload({
        label: formLabel,
        assignedUserId: formAssignedUserId,
        roleIds: formRoleIds,
        allowedModels: formAllowedModelIds.join("\n"),
        modelAccess,
        ipAllowlist: formIpAllowlist,
        expiresInHours: formExpiresHours,
        rateLimitRpm: formRateLimit,
        selfRotationEnabled: formSelfRotation,
        rotationIntervalHours: formRotationHours,
        mcpServerNames: formMcpServerNames,
        allowClientDeclaredTools: formAllowClientTools,
        plantCanaryTokens: data.canaryTokensLicensed ? formPlantCanaryTokens : undefined,
      }, Boolean(editingKey), expiryChanged)
      const response = await consoleFetch(editingKey ? `/api/v1/integration-access-keys/${editingKey.id}` : "/api/v1/integration-access-keys", {
        method: editingKey ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })
      if (!response.ok) {
        const err = await response.json().catch(() => ({}))
        addToast(errorMessageOf(err, "Failed to save key"), "error")
        return
      }
      const saved = await response.json()
      tokenAction = "created"
      tokenCopied = false
      plaintextToken = saved.data.plaintextToken ?? null
      sheetOpen = false
      await loadData()
      addToast(editingKey ? "Integration access key updated" : "Integration access key created", "success")
    } catch {
      addToast("Could not save key. Check the form values and your connection.", "error")
    } finally {
      saving = false
    }
  }

  async function revokeKey(id: string) {
    saving = true
    try {
      const response = await consoleFetch(`/api/v1/integration-access-keys/${id}`, { method: "DELETE" })
      if (response.ok) {
        revokeTarget = null
        await loadData()
        addToast("Key revoked", "success")
      } else {
        addToast("Failed to revoke key", "error")
      }
    } catch {
      addToast("Could not revoke key. Check your connection.", "error")
    } finally {
      saving = false
    }
  }

  async function copyToken() {
    if (!plaintextToken) return
    try {
      await navigator.clipboard.writeText(plaintextToken)
      tokenCopied = true
      setTimeout(() => {
        tokenCopied = false
      }, 2000)
    } catch {
      addToast("Could not access clipboard. Select and copy the key before closing.", "error")
    }
  }

</script>

<svelte:head>
  <title>Integration Keys - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <div class="flex items-center justify-between gap-4">
    <div>
      <h1 class="text-2xl font-semibold text-[var(--ellmgate-text)]">Integration Access Keys</h1>
      <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">
        Static Bearer keys for AI platforms (n8n, LangChain, custom services). Keys route through the Ellmgate Gateway with RBAC and audit.
      </p>
      <details class="mt-3 text-sm text-[var(--ellmgate-text-secondary)]">
        <summary class="cursor-pointer">Additional governance controls and coverage</summary>
      <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]" data-testid="integration-keys-budget-status">
        Request, token and estimated-cost budgets are managed in
        <a href="/usage?tab=gateway-budgets" class="underline underline-offset-2 hover:text-[var(--ellmgate-text)]">Usage &amp; Limits</a>.
        Budgets cover every caller, so a key counts towards everyone, user, role and department budgets as well as its own. Requests reserve budget before model dispatch across chat, streaming, Responses and embeddings. Token and cost limits require bounded estimates; missing pricing or unknown usage is handled conservatively.
      </p>
      <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]" data-testid="integration-keys-mcp-allowlist-status">
        Key-scoped MCP/tool allowlists are always enforced on chat completions (stream and non-stream) and Responses. Manage safe capability-name allowlists on
        <a href="/mcp-servers" class="underline underline-offset-2 hover:text-[var(--ellmgate-text)]">MCP Servers</a>
        (Tool allowlist tab).
        See
        <a href="/gateway-ops" class="underline underline-offset-2 hover:text-[var(--ellmgate-text)]">Gateway Ops</a>
        for MCP governance status — this page does not edit tool allowlists or show raw tool args/results.
      </p>
      <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]" data-testid="integration-keys-exact-cache-status">
        Response caching is not enabled for integration keys.
        See
        <a href="/gateway-ops" class="underline underline-offset-2 hover:text-[var(--ellmgate-text)]">Gateway Ops</a>
        for cache status — this page does not edit cache policy or show cached responses.
      </p>
      <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]" data-testid="integration-keys-ce-guardrail-status">
        Community guardrail essentials can be enabled with GATEWAY_CE_GUARDRAIL_ESSENTIALS_ENABLED (off by default) and apply to non-streaming chat completions. Guardrail settings are configured through environment variables. DLP, Advisor and attachment scanning are Enterprise capabilities.
        See
        <a href="/gateway-ops" class="underline underline-offset-2 hover:text-[var(--ellmgate-text)]">Gateway Ops</a>
        for guardrail status — this page does not edit guardrail policy or show matched secret text.
      </p>
      </details>
    </div>
    <div class="flex items-center gap-2 shrink-0">
      <button class="icon-btn order-last" onclick={() => { showHelp = true }} aria-label="Help" title="How to use integration keys">
        <CircleHelp class="h-4 w-4" />
      </button>
      <button
        type="button"
        class="btn-ghost {showRevokedKeys ? 'text-[var(--ellmgate-text-secondary)]' : ''}"
        onclick={toggleRevokedKeys}
        title="Show revoked integration keys"
      >
        {showRevokedKeys ? "Hide revoked keys" : "Show revoked keys"}
      </button>
      {#if canManage}
        <button type="button" class="btn-primary flex items-center gap-2 order-[900]" onclick={openCreate}>
          <Plus class="h-4 w-4" />
          Create key
        </button>
      {/if}
    </div>
  </div>

  <IntegrationConnectionGuide baseUrl={gatewayBaseUrl} />

  {#if !loading}
    <div class="card p-4 space-y-4">
      <div class="flex flex-wrap items-center gap-3">
        <Filter class="h-4 w-4 text-slate-400 shrink-0" />
        <SearchInput
          bind:value={searchQuery}
          placeholder="Search platform, user, roles, models, or status…"
          maxWidth="min-w-[240px] flex-1 max-w-md"
        />
        <select
          value={statusFilter}
          onchange={(e) => {
            statusFilter = e.currentTarget.value as IntegrationKeyStatusFilter
          }}
          class="select-field text-sm py-1.5 w-auto min-w-[130px]"
          aria-label="Filter by status"
        >
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="expired">Expired</option>
          <option value="revoked">Revoked</option>
        </select>
        <select
          value={roleFilter}
          onchange={(e) => {
            roleFilter = e.currentTarget.value
          }}
          class="select-field text-sm py-1.5 w-auto min-w-[150px]"
          aria-label="Filter by role"
        >
          <option value="">All roles</option>
          {#each roles as role (role.id)}
            <option value={role.id}>{role.name}</option>
          {/each}
        </select>
        <select
          value={assignedUserFilter}
          onchange={(e) => {
            assignedUserFilter = e.currentTarget.value
          }}
          class="select-field text-sm py-1.5 w-auto min-w-[170px]"
          aria-label="Filter by assigned user"
        >
          <option value="">All users</option>
          <option value="unassigned">Unassigned</option>
          {#each users as user (user.id)}
            <option value={user.id}>{user.displayName}</option>
          {/each}
        </select>
        <select
          value={modelsFilter}
          onchange={(e) => {
            modelsFilter = e.currentTarget.value as IntegrationKeyModelsFilter
          }}
          class="select-field text-sm py-1.5 w-auto min-w-[150px]"
          aria-label="Filter by model restrictions"
        >
          <option value="">All models</option>
          <option value="restricted">Model restricted</option>
          <option value="all">All allowed models</option>
        </select>
        <select
          value={ipAllowlistFilter}
          onchange={(e) => {
            ipAllowlistFilter = e.currentTarget.value as IntegrationKeyIpFilter
          }}
          class="select-field text-sm py-1.5 w-auto min-w-[150px]"
          aria-label="Filter by IP allowlist"
        >
          <option value="">All IP rules</option>
          <option value="with">Has IP allowlist</option>
          <option value="without">No IP allowlist</option>
        </select>
        <select
          value={sortBy}
          onchange={(e) => {
            sortBy = e.currentTarget.value as IntegrationKeySortFilter
          }}
          class="select-field text-sm py-1.5 w-auto min-w-[150px]"
          aria-label="Sort integration keys"
        >
          <option value="platform">Platform (A–Z)</option>
          <option value="user">Assigned user</option>
          <option value="status">Status</option>
          <option value="created">Recently created</option>
          <option value="expires">Expires soon</option>
        </select>
      </div>
      <div class="flex flex-wrap items-center gap-4">
        {#if activeFilterCount > 0}
          <button type="button" class="btn-ghost" onclick={clearFilters}>
            Clear filters ({activeFilterCount})
          </button>
        {/if}
        {#if keys.length > 0}
          <span class="text-xs text-[var(--ellmgate-text-secondary)] ml-auto">
            {filteredKeys.length} of {keys.length} key{keys.length === 1 ? "" : "s"}
            {#if activeFilterCount > 0}
              matching filters
            {/if}
          </span>
        {/if}
      </div>
    </div>
  {/if}

  <div class="card overflow-hidden">
    <div class="overflow-x-auto">
      <table class="data-table">
        <thead>
          <tr>
            <th>Platform</th>
            <th>Assigned to</th>
            <th>Roles</th>
            <th>Models</th>
            <th>IP allowlist</th>
            <th>Rate limit</th>
            <th>Expires</th>
            <th>Status</th>
            <th class="text-right">Actions</th>
          </tr>
        </thead>
        <tbody>
          {#if loading}
            <LoadingSkeleton colspan={9} columns={9} />
          {:else if keys.length === 0}
            <tr>
              <td colspan="9" class="px-5 py-12 text-center text-sm text-slate-400">
                {showRevokedKeys
                  ? "No integration keys found."
                  : "No active integration keys. Revoked keys are hidden — use Show revoked keys to list them."}
              </td>
            </tr>
          {:else if filteredKeys.length === 0 && activeFilterCount > 0}
            <tr>
              <td colspan="9" class="px-5 py-12 text-center text-sm text-slate-400">
                No integration keys match the current filters.
              </td>
            </tr>
          {:else}
            {#each filteredKeys as key (key.id)}
              {@const status = keyStatus(key)}
              <tr>
                <td>
                  <div class="font-medium text-[var(--ellmgate-text)]">{key.label}</div>
                  {#if key.rotatedAt}<div class="text-xs text-[var(--ellmgate-text-secondary)]">Rotated {new Date(key.rotatedAt).toLocaleString()}</div>{/if}
                  {#if key.createdByEmail}
                    <div class="text-xs text-slate-400 mt-0.5">Created by {key.createdByEmail}</div>
                  {/if}
                </td>
                <td class="text-sm text-[var(--ellmgate-text-secondary)]">
                  {#if key.assignedUser}
                    <div class="font-medium text-[var(--ellmgate-text)]">{key.assignedUser.displayName}</div>
                    <div class="text-xs">{key.assignedUser.email}</div>
                  {:else}
                    <span class="text-xs text-slate-400">Service account</span>
                  {/if}
                </td>
                <td class="text-sm text-[var(--ellmgate-text-secondary)]">{formatRoleNames(key.roleIds)}</td>
                <td class="text-xs font-mono text-[var(--ellmgate-text-secondary)]">{formatModels(key.allowedModelIds)}</td>
                <td class="text-xs font-mono text-[var(--ellmgate-text-secondary)]">{formatIpAllowlist(key.ipAllowlist ?? [])}</td>
                <td class="text-sm text-[var(--ellmgate-text-secondary)]">
                  {key.rateLimitRpm ? `${key.rateLimitRpm}/min` : "Default"}
                </td>
                <td class="text-sm text-[var(--ellmgate-text-secondary)]">
                  {key.expiresAt ? new Date(key.expiresAt).toLocaleString() : "Never"}
                </td>
                <td>
                  <span class="badge {status.class}">{status.label}</span>
                </td>
                <td>
                  <div class="flex items-center justify-end gap-1">
                    <button
                      type="button"
                      class="icon-btn"
                      aria-label="Usage for {key.label}"
                      title="Usage"
                      onclick={() => { usageTarget = key }}
                    >
                      <BarChart3 size={16} />
                    </button>
                    <a
                      class="icon-btn"
                      href={`/usage?tab=gateway-budgets&integrationKeyId=${key.id}`}
                      aria-label="Budget policies for {key.label}"
                      title="Budget policies"
                    >
                      <DollarSign size={16} />
                    </a>
                    {#if status.actions.edit}
                      <button
                        type="button"
                        class="icon-btn"
                        disabled={saving}
                        aria-label="Edit {key.label}"
                        title="Edit"
                        onclick={() => openEdit(key)}
                      >
                        <Pencil size={16} />
                      </button>
                      <button
                        type="button"
                        class="icon-btn"
                        disabled={saving || !status.actions.rotate}
                        aria-label="Rotate the token for {key.label}"
                        title={status.label === "Expired" ? "Expired keys cannot be rotated" : "Rotate token"}
                        onclick={() => { rotationOverlapSeconds = 1800; rotateTarget = key }}
                      >
                        <RotateCw size={16} />
                      </button>
                      <span class="mx-1 h-5 w-px bg-[var(--ellmgate-border)]" aria-hidden="true"></span>
                      <button
                        type="button"
                        class="icon-btn icon-btn-destructive"
                        disabled={saving}
                        aria-label="Revoke {key.label}"
                        title="Revoke"
                        onclick={() => { revokeTarget = key }}
                      >
                        <XCircle size={16} />
                      </button>
                    {/if}
                  </div>
                </td>
              </tr>
            {/each}
          {/if}
        </tbody>
      </table>
    </div>
  </div>
</div>

<IntegrationKeyEditorSheet bind:sheetOpen {editingKey} {users} {roles} {saving} selectableModelCount={(data.selectableModels ?? []).length} activatableMcpServers={data.activatableMcpServers} {modelsForSelectedRoles} {orphanedModelIds} {modelSelectionIncomplete} bind:formLabel bind:formAssignedUserId {formRoleIds} {formAllowedModelIds} bind:modelAccess bind:formIpAllowlist bind:formExpiresHours bind:expiryChanged bind:formRateLimit bind:formSelfRotation bind:formRotationHours {formMcpServerNames} bind:formAllowClientTools canaryTokensLicensed={data.canaryTokensLicensed} bind:formPlantCanaryTokens {toggleRole} {toggleModel} {toggleMcpServer} {resetForm} {saveKey} />

{#if plaintextToken}
  <div
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm"
    role="dialog"
    aria-modal="true"
    aria-label={`Integration key ${tokenAction}`}
  >
    <div class="w-full max-w-lg rounded-xl bg-[var(--ellmgate-surface)] shadow-2xl border border-[var(--ellmgate-border)] mx-4">
      <div class="px-6 py-4 border-b border-[var(--ellmgate-border)]">
        <h3 class="text-lg font-semibold text-emerald-600 dark:text-emerald-400">Integration key {tokenAction}</h3>
      </div>

      <div class="px-6 py-5 space-y-4">
        <div class="rounded-lg bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-700/50 p-3">
          <p class="text-sm font-medium text-amber-800 dark:text-amber-200">
            Copy this key now. It will not be shown again.
          </p>
          <p class="mt-1 text-xs text-amber-600 dark:text-amber-300">
            Use it as the API key in n8n or other platforms. Set the OpenAI base URL to
            <code class="font-mono">{gatewayBaseUrl}</code>.
          </p>
        </div>

        <div class="relative">
          <code class="block rounded-lg bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))] border border-[var(--ellmgate-border)] p-3 pr-20 text-xs font-mono text-[var(--ellmgate-text)] break-all select-all">
            {plaintextToken}
          </code>
          <button
            type="button"
            class="absolute top-2 right-2 inline-flex items-center gap-1 rounded-md border border-[var(--ellmgate-border)] bg-white dark:bg-slate-700 px-2 py-1 text-xs font-medium text-[var(--ellmgate-text-secondary)] hover:bg-slate-50 dark:hover:bg-slate-600 transition-colors"
            onclick={copyToken}
          >
            {#if tokenCopied}
              <Check class="h-3.5 w-3.5" />
              Copied
            {:else}
              <Copy class="h-3.5 w-3.5" />
              Copy
            {/if}
          </button>
        </div>
      </div>

      <div class="flex justify-end px-6 py-4 border-t border-[var(--ellmgate-border)]">
        <button type="button" class="btn-primary" onclick={() => { plaintextToken = null }}>Done</button>
      </div>
    </div>
  </div>
{/if}

{#if usageTarget}
  <Sheet bind:open={() => usageTarget !== null, (open) => { if (!open) usageTarget = null }} title={`Usage: ${usageTarget.label}`} width="2xl">
    {#snippet content()}
      <div class="px-6 py-5">{#if usageTarget}{#key usageTarget.id}<IntegrationKeyUsage keyId={usageTarget.id} />{/key}{/if}</div>
    {/snippet}
  </Sheet>
{/if}

{#if rotateTarget}
  <Sheet bind:open={() => rotateTarget !== null, (open) => { if (!open) rotateTarget = null }} title={`Rotate: ${rotateTarget.label}`} width="lg">
    {#snippet content()}
      <div class="px-6 py-5 space-y-4">
        <p>Replace the secret while keeping this key's permissions, limits and usage attribution.</p>
        <label for="rotation-overlap">Keep the previous secret valid for</label>
        <select id="rotation-overlap" class="select-field" bind:value={rotationOverlapSeconds}>
          <option value={0}>No overlap — immediate replacement</option>
          <option value={1800}>30 minutes</option>
          <option value={3600}>1 hour</option>
          <option value={86400}>24 hours</option>
        </select>
        <p class="text-sm text-[var(--ellmgate-text-secondary)]">Copy the replacement once and update the external application before the overlap ends. Revoking the key disables both secrets. Another overlap rotation is refused while a previous overlap is active. Immediate replacement ends any existing overlap.</p>
      </div>
    {/snippet}
    {#snippet footer()}
      <div class="px-6 py-4 flex gap-3">
        <button type="button" class="btn-primary" disabled={saving} onclick={() => { const target = rotateTarget; rotateTarget = null; if (target) void rotateKey(target) }}>Rotate secret</button>
        <button type="button" class="btn-ghost" onclick={() => { rotateTarget = null }}>Cancel</button>
      </div>
    {/snippet}
  </Sheet>
{/if}

{#if revokeTarget}
  <ConfirmDialog
    open={true}
    title="Revoke integration key"
    message={`Revoke "${revokeTarget.label}"? The gateway will reject this token. The assigned user account is not disabled.`}
    confirmLabel="Revoke"
    variant="danger"
    onconfirm={() => {
      if (revokeTarget) void revokeKey(revokeTarget.id)
      revokeTarget = null
    }}
    oncancel={() => { revokeTarget = null }}
  />
{/if}

<IntegrationKeysHelpSheet bind:open={showHelp} {gatewayBaseUrl} />
