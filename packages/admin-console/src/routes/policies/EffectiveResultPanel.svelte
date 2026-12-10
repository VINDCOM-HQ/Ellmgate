<script lang="ts">
  import { onMount } from "svelte"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import ElevatedEffectiveRows from "#lib/components/elevated-execution/ElevatedEffectiveRows.svelte"
  import { canReadElevatedExecution } from "#lib/components/elevated-execution/elevated-effective-view.ts"
  import type { PickerDevice } from "#lib/components/elevated-execution/elevated-execution-view.ts"
  import { effectiveResult, type EffectivePolicy, type EffectiveSection } from "#lib/policy-controls/effective.ts"
  import { VERDICT_BADGES, VERDICT_LABELS } from "#lib/policy-controls/controls-view.ts"
  import { GATEWAY_ACTION_BADGES, GATEWAY_ACTION_LABELS, gatewayEffectiveResult } from "#lib/policy-controls/gateway-effective.ts"
  import {
    ENGINE_ONLY_NOTE,
    GATEWAY_VIEW_NOTE,
    SURFACE_OPTIONS,
    decidingRuleId,
    layerText,
    type SurfaceId,
  } from "#lib/policy-controls/surface-view.ts"
  import type { RoleSummary } from "#lib/permission-rules.ts"
  import type { DirectoryUser } from "#lib/role-form-lookups.ts"

  let {
    policies,
    roles,
    users,
    surface = $bindable("engine"),
    permissionFlags,
  }: {
    policies: readonly EffectivePolicy[]
    roles: readonly RoleSummary[]
    users: readonly DirectoryUser[]
    surface?: SurfaceId
    permissionFlags?: Readonly<Record<string, boolean>>
  } = $props()

  let roleId = $state("")
  let userId = $state("")
  let activationId = $state("")
  let devices = $state<PickerDevice[]>([])

  const showElevated = $derived(canReadElevatedExecution(permissionFlags))

  onMount(async () => {
    if (!canReadElevatedExecution(permissionFlags)) return
    try {
      const response = await consoleFetch("/api/v1/elevated-execution/targets")
      if (!response.ok) return
      devices = ((await response.json()) as { data: { devices: PickerDevice[] } }).data.devices
    } catch {
      devices = []
    }
  })

  const SECTIONS: readonly { id: EffectiveSection; label: string }[] = [
    { id: "capabilities", label: "Capabilities" },
    { id: "programs", label: "Programs and scripts" },
    { id: "tools", label: "Agent tools" },
  ]

  const caller = $derived({ roleIds: roleId ? [roleId] : [], userId: userId || null })
  const rows = $derived(surface === "engine" ? effectiveResult(policies, caller) : [])
  const gatewayRows = $derived(surface === "gateway" ? gatewayEffectiveResult(policies, caller) : [])
</script>

<section class="space-y-3" aria-labelledby="effective-result-heading">
  <div>
    <h3 id="effective-result-heading" class="text-sm font-semibold text-[var(--ellmgate-text)]">Effective result</h3>
    <p class="mt-0.5 text-xs text-[var(--ellmgate-text-secondary)]">
      What an agent may do for the chosen role or person, across every enabled policy, including the changes in this form. Organisation controls are the floor: they are checked first and the strictest wins, whatever the order. Custom rules can only tighten that floor, and between custom rules policies are checked from the top of the list; the first one that matches decides.
    </p>
  </div>
  <div class="grid gap-3 {showElevated && surface === 'engine' ? 'md:grid-cols-3' : 'md:grid-cols-2'}">
    <label class="block">
      <span class="mb-1 block text-xs font-medium text-[var(--ellmgate-text-secondary)]">Role</span>
      <select class="select-field" bind:value={roleId} aria-label="Effective result role">
        <option value="">No role (organisation-wide policies)</option>
        {#each roles as role (role.id)}
          <option value={role.id}>{role.name}</option>
        {/each}
      </select>
    </label>
    <label class="block">
      <span class="mb-1 block text-xs font-medium text-[var(--ellmgate-text-secondary)]">Person</span>
      <select class="select-field" bind:value={userId} aria-label="Effective result person">
        <option value="">Anyone in this role</option>
        {#each users as user (user.id)}
          <option value={user.id}>{user.displayName || user.email}</option>
        {/each}
      </select>
    </label>
    {#if showElevated && surface === "engine"}
      <label class="block">
        <span class="mb-1 block text-xs font-medium text-[var(--ellmgate-text-secondary)]">Device</span>
        <select class="select-field" bind:value={activationId} aria-label="Effective result device">
          <option value="">Choose a device</option>
          {#each devices as device (device.id)}
            <option value={device.id}>{device.hostname ?? device.id.slice(0, 8)}</option>
          {/each}
        </select>
      </label>
    {/if}
  </div>
  <p class="text-xs text-[var(--ellmgate-text-secondary)]">A person also gets the policies of their roles; pick the role they hold to see both.{#if showElevated && surface === "engine"} Elevated execution needs a person and an enrolled device.{/if}</p>

  <div class="flex flex-wrap items-center gap-2" role="group" aria-label="Effective result app">
    <span class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">App</span>
    {#each SURFACE_OPTIONS as option (option.id)}
      <button
        type="button"
        class="chip-toggle {surface === option.id ? 'chip-toggle-active' : ''}"
        aria-pressed={surface === option.id}
        title={option.description}
        data-surface={option.id}
        onclick={() => (surface = option.id)}
      >{option.label}</button>
    {/each}
  </div>

  {#if surface === "gateway"}
    <div class="space-y-1">
      <p class="text-xs text-[var(--ellmgate-text-secondary)]">{GATEWAY_VIEW_NOTE}</p>
      <p class="text-xs text-[var(--ellmgate-text-secondary)]">{ENGINE_ONLY_NOTE}</p>
    </div>
    <div class="overflow-x-auto rounded-lg border border-[var(--ellmgate-border)]">
      <table class="data-table" aria-label="Effective result in WebUI and integrations">
        <thead>
          <tr>
            <th>Tool</th>
            <th>Result</th>
            <th>Decided by</th>
          </tr>
        </thead>
        <tbody>
          {#each gatewayRows as row (row.id)}
            <tr data-gateway-row={row.id}>
              <td class="text-sm text-[var(--ellmgate-text)]" title={row.description}>{row.label}</td>
              <td><span class="badge whitespace-nowrap {GATEWAY_ACTION_BADGES[row.action]}">{GATEWAY_ACTION_LABELS[row.action]}</span></td>
              <td
                class="text-xs text-[var(--ellmgate-text-secondary)]"
                data-rule-id={decidingRuleId(row.layer)}
                title={decidingRuleId(row.layer) ? `Rule id ${decidingRuleId(row.layer)}` : undefined}
              >{layerText(row.layer, "gateway")}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {:else}
    <div class="overflow-x-auto rounded-lg border border-[var(--ellmgate-border)]">
      <table class="data-table" aria-label="Effective result">
        <thead>
          <tr>
            <th>Action</th>
            <th>Result</th>
            <th>Decided by</th>
          </tr>
        </thead>
        {#each SECTIONS as section (section.id)}
          <tbody>
            <tr>
              <th colspan="3" scope="colgroup" class="text-left">{section.label}</th>
            </tr>
            {#each rows.filter((row) => row.section === section.id) as row (row.id)}
              <tr data-effective-row={row.id}>
                <td class="text-sm text-[var(--ellmgate-text)]" title={row.description}>{row.label}</td>
                <td><span class="badge {VERDICT_BADGES[row.verdict]}">{VERDICT_LABELS[row.verdict]}</span></td>
                <td
                  class="text-xs text-[var(--ellmgate-text-secondary)]"
                  data-rule-id={decidingRuleId(row.layer)}
                  title={decidingRuleId(row.layer) ? `Rule id ${decidingRuleId(row.layer)}` : undefined}
                >{layerText(row.layer, "engine")}</td>
              </tr>
            {/each}
          </tbody>
        {/each}
        {#if showElevated}
          <ElevatedEffectiveRows {userId} {activationId} />
        {/if}
      </table>
    </div>
  {/if}
</section>
