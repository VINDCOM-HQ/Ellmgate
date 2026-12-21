<script lang="ts">
  import SettingsNotice from "#lib/components/settings/SettingsNotice.svelte"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { onMount } from "svelte"
  import Toggle from "#lib/components/Toggle.svelte"
  import PanelSkeleton from "#lib/components/PanelSkeleton.svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import type { SessionExport } from "@vindcom/platform-core/schemas/session-export"
  import {
    ADMIN_CONTENT_ACCESS_OPTIONS,
    chatDownloadAllowed,
    maxTtlLimitDays,
    policyPurposes,
    policyReadOnly,
    readAdminContentAccess,
    type PolicyViewer,
  } from "./session-export-view"

  type Viewer = PolicyViewer
  type Role = { id: string; name: string }

  const MIB = 1024 * 1024
  const purposeLabels: Record<SessionExport.Purpose, string> = {
    colleague: "Colleague",
    support: "Support",
    archive: "Archive",
  }

  let policy = $state<SessionExport.Policy | null>(null)
  let viewer = $state<Viewer>({ isAdmin: false, enterprise: false, dataProtection: false })
  let roles = $state<Role[]>([])
  let loading = $state(true)
  let saving = $state(false)
  let errorMessage = $state("")

  const purposes = $derived(policyPurposes(viewer))
  const readOnly = $derived(policyReadOnly(viewer))
  const ttlLimitDays = $derived(maxTtlLimitDays(viewer))

  onMount(async () => {
    try {
      const response = await consoleFetch("/api/v1/session-export-policy")
      if (!response.ok) throw new Error(`Could not load the policy (${response.status})`)
      const body = await response.json()
      policy = body.data.policy
      viewer = body.data.viewer
      if (viewer.isAdmin) {
        const rolesResponse = await consoleFetch("/api/v1/roles")
        if (rolesResponse.ok) {
          const rolesBody = await rolesResponse.json()
          roles = (rolesBody.data ?? []).map((role: Role) => ({ id: role.id, name: role.name }))
        }
      }
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : "Could not load the policy"
    } finally {
      loading = false
    }
  })

  function update(patch: Partial<SessionExport.Policy>) {
    if (policy) policy = { ...policy, ...patch }
  }

  function togglePurpose(purpose: SessionExport.Purpose, enabled: boolean) {
    if (!policy) return
    const next = enabled
      ? [...new Set([...policy.allowedPurposes, purpose])]
      : policy.allowedPurposes.filter((entry) => entry !== purpose)
    update({ allowedPurposes: next })
  }

  function toggleSupportRole(roleId: string, enabled: boolean) {
    if (!policy) return
    const next = enabled
      ? [...new Set([...policy.supportRoleIds, roleId])]
      : policy.supportRoleIds.filter((entry) => entry !== roleId)
    update({ supportRoleIds: next })
  }

  async function save() {
    if (!policy) return
    saving = true
    errorMessage = ""
    try {
      const response = await consoleFetch("/api/v1/session-export-policy", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(policy),
      })
      const body = await response.json()
      if (!response.ok) throw new Error(errorMessageOf(body, "Could not save the policy"))
      policy = body.data.policy
      addToast("Session export policy saved.")
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : "Could not save the policy"
    } finally {
      saving = false
    }
  }
</script>

{#if loading}
  <PanelSkeleton />
{:else if policy}
  <div class="card p-6 space-y-6">
    <div>
      <div class="text-xs font-semibold uppercase tracking-widest text-[var(--ellmgate-text-secondary)]">Session Exports</div>
      <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">
        How people share sealed session snapshots with named colleagues. Apps pick up changes at their next configuration
        refresh.
      </p>
    </div>

    {#if readOnly}
      <SettingsNotice tone="warning">Only administrators can change this policy. You are viewing the current values.</SettingsNotice>
    {/if}
    {#if errorMessage}
      <SettingsNotice tone="error" role="alert">{errorMessage}</SettingsNotice>
    {/if}

    <div class="grid gap-4 sm:grid-cols-2">
      <div class="flex items-center justify-between gap-4">
        <div>
          <span class="text-sm font-medium text-[var(--ellmgate-text)]">Sharing enabled</span>
          <p class="text-xs text-[var(--ellmgate-text-secondary)]">When off, nobody can create new exports.</p>
        </div>
        <Toggle label="Sharing enabled" checked={policy.enabled} disabled={readOnly} onchange={(value) => update({ enabled: value })} />
      </div>
    </div>

    <div class="grid gap-4 sm:grid-cols-3">
      <label class="block text-sm">
        <span class="font-medium text-[var(--ellmgate-text)]">Maximum size (MiB)</span>
        <input
          class="input-field mt-1.5"
          type="number"
          min="0.0625"
          max="25"
          step="0.5"
          disabled={readOnly}
          value={policy.maxBundleBytes / MIB}
          onchange={(event) => update({ maxBundleBytes: Math.round(Number(event.currentTarget.value) * MIB) })}
        />
      </label>
      <label class="block text-sm">
        <span class="font-medium text-[var(--ellmgate-text)]">Default expiry (days)</span>
        <input
          class="input-field mt-1.5"
          type="number"
          min="1"
          max={policy.maxTtlDays}
          disabled={readOnly}
          value={policy.defaultTtlDays}
          onchange={(event) => update({ defaultTtlDays: Number(event.currentTarget.value) })}
        />
      </label>
      <label class="block text-sm">
        <span class="font-medium text-[var(--ellmgate-text)]">Maximum expiry (days)</span>
        <input
          class="input-field mt-1.5"
          type="number"
          min="1"
          max={ttlLimitDays}
          disabled={readOnly}
          value={policy.maxTtlDays}
          onchange={(event) => update({ maxTtlDays: Number(event.currentTarget.value) })}
        />
        {#if !viewer.enterprise}
          <span class="mt-1 block text-xs text-[var(--ellmgate-text-secondary)]">Up to 90 days. Longer archive retention needs Enterprise.</span>
        {/if}
      </label>
    </div>

    <fieldset class="space-y-2">
      <legend class="text-sm font-medium text-[var(--ellmgate-text)]">Allowed purposes</legend>
      <div class="flex flex-wrap gap-4">
        {#each purposes as purpose (purpose)}
          <label class="flex items-center gap-2 text-sm text-[var(--ellmgate-text)]">
            <input
              type="checkbox"
              disabled={readOnly}
              checked={policy.allowedPurposes.includes(purpose)}
              onchange={(event) => togglePurpose(purpose, event.currentTarget.checked)}
            />
            {purposeLabels[purpose]}
          </label>
        {/each}
      </div>
    </fieldset>

    <fieldset class="space-y-2">
      <legend class="text-sm font-medium text-[var(--ellmgate-text)]">Who people can share with</legend>
      <div class="grid gap-3 sm:grid-cols-2">
        {#each [["users", "Named users"], ["roles", "Roles"], ["departments", "Departments"], ["includeSubDepartments", "Include sub-departments"]] as [key, label] (key)}
          <div class="flex items-center justify-between gap-4">
            <span class="text-sm text-[var(--ellmgate-text)]">{label}</span>
            <Toggle
              {label}
              disabled={readOnly}
              checked={policy.audience[key as keyof SessionExport.Policy["audience"]]}
              onchange={(value) => policy && update({ audience: { ...policy.audience, [key]: value } })}
            />
          </div>
        {/each}
      </div>
    </fieldset>

    {#if policy.allowedPurposes.includes("support")}
      <fieldset class="space-y-2">
        <legend class="text-sm font-medium text-[var(--ellmgate-text)]">Support roles</legend>
        <p class="text-xs text-[var(--ellmgate-text-secondary)]">A support export is shared only with these roles.</p>
        {#if readOnly}
          <p class="text-sm text-[var(--ellmgate-text-secondary)]">{policy.supportRoleIds.length} role(s) configured.</p>
        {:else if roles.length === 0}
          <p class="text-sm text-[var(--ellmgate-text-secondary)]">No roles exist yet. Create one on the Users and Roles page.</p>
        {:else}
          <div class="flex flex-wrap gap-4">
            {#each roles as role (role.id)}
              <label class="flex items-center gap-2 text-sm text-[var(--ellmgate-text)]">
                <input
                  type="checkbox"
                  checked={policy.supportRoleIds.includes(role.id)}
                  onchange={(event) => toggleSupportRole(role.id, event.currentTarget.checked)}
                />
                {role.name}
              </label>
            {/each}
          </div>
        {/if}
      </fieldset>
    {/if}

    <div class="grid gap-4 sm:grid-cols-3">
      <label class="block text-sm">
        <span class="font-medium text-[var(--ellmgate-text)]">Tool output</span>
        <select
          class="select-field mt-1.5"
          disabled={readOnly}
          value={policy.toolOutput}
          onchange={(event) => update({ toolOutput: event.currentTarget.value === "none" ? "none" : "truncated" })}
        >
          <option value="truncated">Keep, truncated</option>
          <option value="none">Remove</option>
        </select>
      </label>
      <label class="block text-sm">
        <span class="font-medium text-[var(--ellmgate-text)]">Secrets found at upload</span>
        <select
          class="select-field mt-1.5"
          disabled={readOnly}
          value={policy.secretHandling}
          onchange={(event) => update({ secretHandling: event.currentTarget.value === "block" ? "block" : "redact" })}
        >
          <option value="redact">Redact and accept</option>
          <option value="block">Reject the upload</option>
        </select>
      </label>
      <label class="block text-sm">
        <span class="font-medium text-[var(--ellmgate-text)]">Administrator content access</span>
        <select
          class="select-field mt-1.5"
          disabled={readOnly}
          value={policy.adminContentAccess}
          onchange={(event) =>
            update({ adminContentAccess: readAdminContentAccess(event.currentTarget.value) })}
        >
          {#each ADMIN_CONTENT_ACCESS_OPTIONS as option (option.value)}
            <option value={option.value}>{option.label}</option>
          {/each}
        </select>
      </label>
    </div>

    <div class="grid gap-4 sm:grid-cols-2">
      <div class="flex items-center justify-between gap-4">
        <div>
          <span class="text-sm font-medium text-[var(--ellmgate-text)]">Include reasoning</span>
          <p class="text-xs text-[var(--ellmgate-text-secondary)]">Off removes model reasoning before the export is sealed.</p>
        </div>
        <Toggle label="Include reasoning" checked={policy.includeReasoning} disabled={readOnly} onchange={(value) => update({ includeReasoning: value })} />
      </div>
      <div class="flex items-center justify-between gap-4">
        <div>
          <span class="text-sm font-medium text-[var(--ellmgate-text)]">Owners can delete</span>
          <p class="text-xs text-[var(--ellmgate-text-secondary)]">Administrators can always delete unless an export is on legal hold.</p>
        </div>
        <Toggle label="Owners can delete" checked={policy.ownerCanDelete} disabled={readOnly} onchange={(value) => update({ ownerCanDelete: value })} />
      </div>
      <div class="flex items-center justify-between gap-4">
        <div>
          <span class="text-sm font-medium text-[var(--ellmgate-text)]">People can download their own chats</span>
          <p class="text-xs text-[var(--ellmgate-text-secondary)]">
            Off hides Export in the WebUI and refuses downloads. Every download is recorded in the audit trail.
          </p>
        </div>
        <Toggle
          label="People can download their own chats"
          checked={chatDownloadAllowed(policy)}
          disabled={readOnly}
          onchange={(value) => update({ ownerCanDownload: value })}
        />
      </div>
    </div>

    {#if viewer.dataProtection}
      <p class="text-xs text-[var(--ellmgate-text-secondary)]">
        Enterprise data protection is active: personal data, card numbers and your custom patterns are also checked at upload.
      </p>
    {/if}

    {#if !readOnly}
      <div class="flex justify-end">
        <button type="button" class="btn-primary" disabled={saving} onclick={save}>{saving ? "Saving..." : "Save policy"}</button>
      </div>
    {/if}
  </div>
{:else}
  <SettingsNotice tone="error" role="alert">{errorMessage || "Could not load the policy"}</SettingsNotice>
{/if}
