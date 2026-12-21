<script lang="ts">
  import { Building2 } from "@lucide/svelte"
  import { formatDate, type Department, type DepartmentMembership, type User } from "./user-directory.ts"

  let {
    departments,
    memberships,
    primaryDepartment,
    selectedDepartmentId = $bindable(),
    saving,
    canManage,
    onSave,
    showSave = true,
  }: {
    departments: readonly Department[]
    memberships: readonly DepartmentMembership[]
    primaryDepartment: User["primaryDepartment"]
    selectedDepartmentId: string
    saving: boolean
    canManage: boolean
    onSave: () => void
    showSave?: boolean
  } = $props()

  function departmentLabel(departmentId: string): string {
    const department = departments.find((d) => d.id === departmentId)
    return department ? `${department.name} (${department.code})` : departmentId
  }
</script>

<div>
  <h3 class="text-xs font-semibold text-[var(--ellmgate-text-secondary)] uppercase tracking-wider mb-3 flex items-center gap-2">
    <Building2 class="h-3.5 w-3.5" /> Primary Department
  </h3>
  <div class="space-y-3">
    {#if canManage}
      <select aria-label="Primary department" disabled={saving} class="select-field w-full" bind:value={selectedDepartmentId}>
        <option value="">Unassigned</option>
        {#each departments as department}
          <option value={department.id}>{department.name} ({department.code})</option>
        {/each}
      </select>
      {#if showSave}<button class="btn-primary" disabled={saving || !selectedDepartmentId} onclick={onSave}>
        {saving ? "Saving..." : "Assign Primary Department"}
      </button>{/if}
    {:else}
      <p class="text-sm text-[var(--ellmgate-text)]">
        {primaryDepartment ? `${primaryDepartment.name} (${primaryDepartment.code})` : "Unassigned"}
      </p>
    {/if}
    {#if memberships.length > 0}
      <div class="space-y-1">
        {#each memberships as membership}
          <p class="text-xs text-[var(--ellmgate-text-secondary)]">
            {departmentLabel(membership.departmentId)} · from {formatDate(membership.effectiveFrom)}
            {#if membership.effectiveTo} · to {formatDate(membership.effectiveTo)}{/if}
          </p>
        {/each}
      </div>
    {/if}
  </div>
</div>
