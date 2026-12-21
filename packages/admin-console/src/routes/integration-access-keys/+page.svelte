<script lang="ts">
  import { allPages } from "#lib/console-pages.ts"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import IntegrationKeysHelpSheet from "#lib/components/integration-access-keys/IntegrationKeysHelpSheet.svelte"
  import type { IntegrationKey, RoleOption, UserOption } from "#lib/components/integration-access-keys/integration-key-types.ts"
  import IntegrationKeyUsage from "#lib/components/IntegrationKeyUsage.svelte"
  import IntegrationKeyRotationDialog from "#lib/components/integration-access-keys/IntegrationKeyRotationDialog.svelte"
  import IntegrationConnectionGuide from "#lib/components/IntegrationConnectionGuide.svelte"
  import LoadingSkeleton from "#lib/components/LoadingSkeleton.svelte"
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import Sheet from "#lib/components/Sheet.svelte"
  import IntegrationKeyFilters from "#lib/components/integration-access-keys/IntegrationKeyFilters.svelte"
  import ConfirmDialog from "#lib/components/ConfirmDialog.svelte"
  import { Plus, CircleHelp, BarChart3, DollarSign, Pencil, RotateCw, XCircle } from "@lucide/svelte"
  import {
    countActiveIntegrationKeyFilters,
    defaultIntegrationKeyFilterState,
    filterAndSortIntegrationKeys,
    resolveIntegrationKeyStatus,
    canManageIntegrationKeys,
    integrationKeyActions,
    type IntegrationKeyActions,
  } from "#lib/integration-access-key-filters.ts"

  let { data } = $props()

  const gatewayBaseUrl = $derived(data.gatewayBaseUrl)

  let keys: IntegrationKey[] = $state([])
  let roles: RoleOption[] = $state([])
  let users: UserOption[] = $state([])
  let loading = $state(true)
  let saving = $state(false)
  let revokeTarget: IntegrationKey | null = $state(null)
  let usageTarget: IntegrationKey | null = $state(null)
  let rotateTarget: IntegrationKey | null = $state(null)
  let showHelp = $state(false)
  let showRevokedKeys = $state(false)
  let filters = $state(defaultIntegrationKeyFilterState())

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

  const filteredKeys = $derived(filterAndSortIntegrationKeys(keys, filters, { roleNameById }))
  const activeFilterCount = $derived(countActiveIntegrationKeyFilters(filters))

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


</script>

<svelte:head>
  <title>Integration Keys - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <div class="flex flex-wrap items-start justify-between gap-4">
    <div>
      <h1 class="text-2xl font-semibold text-[var(--ellmgate-text)]">Integration Access Keys</h1>
      <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">
        Connect applications to the Gateway with controlled model and tool access.
      </p>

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
        <a class="btn-primary flex items-center gap-2 order-[900]" href="/integration-access-keys/new">
          <Plus class="h-4 w-4" />
          Create key
        </a>
      {/if}
    </div>
  </div>

  <IntegrationConnectionGuide baseUrl={gatewayBaseUrl} />

  {#if !loading}
    <IntegrationKeyFilters bind:filters {roles} {users} count={filteredKeys.length} total={keys.length} />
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
              <td colspan="9" class="px-5 py-12 text-center text-sm text-[var(--ellmgate-text-secondary)]">
                {showRevokedKeys
                  ? "No integration keys found."
                  : "No active keys. Create a key to connect an application."}
              </td>
            </tr>
          {:else if filteredKeys.length === 0 && activeFilterCount > 0}
            <tr>
              <td colspan="9" class="px-5 py-12 text-center text-sm text-[var(--ellmgate-text-secondary)]">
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
                    <div class="text-xs text-[var(--ellmgate-text-secondary)] mt-0.5">Created by {key.createdByEmail}</div>
                  {/if}
                </td>
                <td class="text-sm text-[var(--ellmgate-text-secondary)]">
                  {#if key.assignedUser}
                    <div class="font-medium text-[var(--ellmgate-text)]">{key.assignedUser.displayName}</div>
                    <div class="text-xs">{key.assignedUser.email}</div>
                  {:else}
                    <span class="text-xs text-[var(--ellmgate-text-secondary)]">Service account</span>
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
                      <a class="icon-btn" href={`/integration-access-keys/${key.id}`} aria-label="Edit {key.label}" title="Edit">
                        <Pencil size={16} />
                      </a>
                      <button
                        type="button"
                        class="icon-btn"
                        disabled={saving || !status.actions.rotate}
                        aria-label="Rotate the token for {key.label}"
                        title={status.label === "Expired" ? "Expired keys cannot be rotated" : "Rotate token"}
                        onclick={() => { rotateTarget = key }}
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


{#if rotateTarget}
  <IntegrationKeyRotationDialog keyId={rotateTarget.id} label={rotateTarget.label} onclose={() => { rotateTarget = null }} onrotated={() => { void loadData() }} />
{/if}

{#if usageTarget}
  <Sheet bind:open={() => usageTarget !== null, (open) => { if (!open) usageTarget = null }} title={`Usage: ${usageTarget.label}`} width="2xl">
    {#snippet content()}
      <div class="px-6 py-5">{#if usageTarget}{#key usageTarget.id}<IntegrationKeyUsage keyId={usageTarget.id} />{/key}{/if}</div>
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
