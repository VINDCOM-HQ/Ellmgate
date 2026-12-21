<script lang="ts">
  import { Check } from "@lucide/svelte"
  import UserMultiSelect from "#lib/components/form/UserMultiSelect.svelte"
  import { policyTargetSummary, type RoleSummary } from "#lib/permission-rules.ts"
  import type { DirectoryUser } from "#lib/role-form-lookups.ts"

  let {
    roles,
    selectedRoleIds,
    users,
    usersLoading = false,
    selectedUserIds,
    onRolesChange,
    onUsersChange,
  }: {
    roles: readonly RoleSummary[]
    selectedRoleIds: readonly string[]
    users: readonly DirectoryUser[]
    usersLoading?: boolean
    selectedUserIds: readonly string[]
    onRolesChange: (ids: string[]) => void
    onUsersChange: (ids: string[]) => void
  } = $props()

  function toggleRole(roleId: string) {
    onRolesChange(
      selectedRoleIds.includes(roleId)
        ? selectedRoleIds.filter((id) => id !== roleId)
        : [...selectedRoleIds, roleId],
    )
  }
</script>

<div>
  <span class="block text-sm font-medium text-[var(--ellmgate-text)] mb-2">Apply to Roles</span>
  {#if roles.length === 0}
    <p class="text-xs text-[var(--ellmgate-text-secondary)] py-2">No roles defined. Without specific users, this policy will apply to all users.</p>
  {:else}
    <div class="flex flex-wrap gap-2">
      {#each roles as role}
        <button
          class="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm transition-colors
            {selectedRoleIds.includes(role.id)
              ? 'border-[var(--ellmgate-primary)] bg-[color-mix(in_srgb,var(--ellmgate-primary)_10%,transparent)] text-[var(--ellmgate-text)]'
              : 'border-[var(--ellmgate-border)] text-[var(--ellmgate-text-secondary)] hover:border-[color-mix(in_srgb,var(--ellmgate-text)_30%,var(--ellmgate-border))]'}"
          onclick={() => toggleRole(role.id)}
        >
          {#if selectedRoleIds.includes(role.id)}
            <Check class="h-3.5 w-3.5" strokeWidth={2} />
          {/if}
          {role.name}
        </button>
      {/each}
    </div>
  {/if}
</div>

<div>
  <span class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Specific users</span>
  <p class="text-xs text-[var(--ellmgate-text-secondary)] mb-2">Optional. Roles are the main way to target a policy; add people here only for exceptions. At the same priority, a policy aimed at a user wins over role and organisation-wide policies.</p>
  <UserMultiSelect
    id="policy-user-targets"
    {users}
    selected={selectedUserIds}
    loading={usersLoading}
    onchange={onUsersChange}
  />
  <p class="mt-1.5 text-xs text-[var(--ellmgate-text-secondary)]">{policyTargetSummary(selectedRoleIds.length, selectedUserIds.length)}</p>
</div>
