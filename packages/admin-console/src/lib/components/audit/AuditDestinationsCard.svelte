<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import { Route } from "@lucide/svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import LicenseFeatureGate from "#lib/components/LicenseFeatureGate.svelte"
  import { isFeatureLicensed, toFeatureAccess } from "#lib/license-feature-ui.ts"
  import {
    DESTINATION_OPTIONS,
    USE_DEFAULT,
    canManageDestinations,
    choiceLabel,
    destinationLabel,
    formChanged,
    formFrom,
    groupRows,
    parseChoice,
    parseDestination,
    policyFrom,
    readAuditDestinations,
    withDefault,
    withGroupChoice,
    type AuditDestinations,
    type DestinationForm,
  } from "#lib/components/audit/audit-destinations-view.ts"

  const access = $derived(toFeatureAccess(page.data.licenseFeatureAccess?.auditExport, "needs_enterprise"))
  const licensed = $derived(isFeatureLicensed(access))
  const canManage = $derived(canManageDestinations(page.data.permissionFlags))

  let view = $state<AuditDestinations | null>(null)
  let form = $state<DestinationForm | null>(null)
  let loading = $state(true)
  let failed = $state(false)
  let saving = $state(false)
  const rows = $derived(view ? groupRows(view) : [])
  const changed = $derived(view !== null && form !== null && formChanged(form, view))

  function show(next: AuditDestinations) {
    view = next
    form = formFrom(next)
  }

  async function load() {
    try {
      const response = await consoleFetch("/api/v1/audit-trail/destinations")
      const next = response.ok ? readAuditDestinations(await response.json()) : null
      if (next) show(next)
      failed = next === null
    } catch {
      failed = true
    } finally {
      loading = false
    }
  }

  async function save() {
    if (!form) return
    saving = true
    try {
      const response = await consoleFetch("/api/v1/audit-trail/destinations", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(policyFrom(form)),
      })
      const body = await response.json().catch(() => null)
      const next = response.ok ? readAuditDestinations(body) : null
      if (!next) {
        addToast(errorMessageOf(body, "The audit destinations could not be saved."), "error")
        return
      }
      show(next)
      addToast("Audit destinations saved. Devices apply them at their next configuration check.")
    } catch {
      addToast("The audit destinations could not be saved.", "error")
    } finally {
      saving = false
    }
  }

  onMount(() => {
    if (licensed) load()
    else loading = false
  })
</script>

<div class="card p-4 space-y-3" data-testid="audit-destinations">
  <div class="flex items-center gap-2">
    <Route class="h-4 w-4 text-[var(--ellmgate-text-secondary)]" strokeWidth={1.75} />
    <h2 class="text-sm font-semibold text-[var(--ellmgate-text)]">Audit destinations</h2>
    <span class="badge badge-cyan">Enterprise</span>
  </div>
  <p class="text-sm text-[var(--ellmgate-text-secondary)]">
    Where enrolled devices write their audit events: the admin console, the device's OS log (Windows Event Log, macOS
    unified log or Linux journal), or both. Devices receive this in their signed configuration and people cannot change
    it. A device group is the set of devices enrolled with one enrolment token; groups without their own setting use the
    default.
  </p>

  {#if !licensed}
    <LicenseFeatureGate {access} featureLabel="Audit export to the OS log" compact />
  {:else if loading}
    <p class="text-sm text-[var(--ellmgate-text-secondary)]">Loading audit destinations...</p>
  {:else if failed || !view || !form}
    <p class="text-sm text-[var(--ellmgate-text-secondary)]">Audit destinations could not be loaded.</p>
  {:else if canManage}
    <label class="flex flex-wrap items-center gap-3 text-sm">
      <span class="font-medium text-[var(--ellmgate-text)]">Default for every device</span>
      <select
        class="select-field w-64"
        value={form.default}
        disabled={saving}
        onchange={(event) => {
          if (form) form = withDefault(form, parseDestination(event.currentTarget.value, form.default))
        }}
      >
        {#each DESTINATION_OPTIONS as option (option.value)}
          <option value={option.value}>{option.label}</option>
        {/each}
      </select>
    </label>

    {#if rows.length === 0}
      <p class="text-sm text-[var(--ellmgate-text-secondary)]">
        No enrolment tokens yet, so every device uses the default.
      </p>
    {:else}
      <div class="overflow-x-auto">
        <table class="data-table">
          <thead>
            <tr><th>Device group (enrolment token)</th><th>Destination</th></tr>
          </thead>
          <tbody>
            {#each rows as row (row.groupId)}
              <tr>
                <td>
                  <span class="text-[var(--ellmgate-text)]">{row.label}</span>
                  {#if row.revoked}
                    <span class="badge badge-gray ml-1">Revoked</span>
                  {/if}
                </td>
                <td>
                  <select
                    class="select-field w-64"
                    aria-label={`Audit destination for ${row.label}`}
                    value={form.groups[row.groupId] ?? USE_DEFAULT}
                    disabled={saving}
                    onchange={(event) => {
                      if (form) form = withGroupChoice(form, row.groupId, parseChoice(event.currentTarget.value))
                    }}
                  >
                    <option value={USE_DEFAULT}>{choiceLabel(USE_DEFAULT, form.default)}</option>
                    {#each DESTINATION_OPTIONS as option (option.value)}
                      <option value={option.value}>{option.label}</option>
                    {/each}
                  </select>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}

    <div class="flex items-center justify-end gap-2">
      {#if changed}
        <button class="btn-ghost" disabled={saving} onclick={() => view && show(view)}>Discard</button>
      {/if}
      <button class="btn-secondary" disabled={saving || !changed} onclick={save}>
        {saving ? "Saving..." : "Save destinations"}
      </button>
    </div>
  {:else}
    <dl class="space-y-2 text-sm" data-testid="audit-destinations-read-only">
      <div class="flex flex-wrap gap-2">
        <dt class="font-medium text-[var(--ellmgate-text)]">Default for every device:</dt>
        <dd class="text-[var(--ellmgate-text-secondary)]">{destinationLabel(view.default)}</dd>
      </div>
      {#each view.overrides as override (override.groupId)}
        <div class="flex flex-wrap gap-2">
          <dt class="text-[var(--ellmgate-text)]">{override.label}:</dt>
          <dd class="text-[var(--ellmgate-text-secondary)]">{destinationLabel(override.destination)}</dd>
        </div>
      {/each}
    </dl>
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">
      Read only. Changing audit destinations needs the Manage security permission.
    </p>
  {/if}
</div>
