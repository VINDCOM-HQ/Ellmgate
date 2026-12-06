<script lang="ts">
  import Badge from "#lib/components/Badge.svelte"
  import DataTable from "#lib/components/DataTable.svelte"
  import { builtInRoleDescription } from "#lib/built-in-roles.ts"
  import { appliesToSummary, type RoleRecord } from "#lib/role-form.ts"
  import { permissionFlagLabel } from "#lib/role-permission-catalogue.ts"
  import { ShieldCheck, Trash2 } from "@lucide/svelte"

  let {
    roles,
    loading,
    canDelete,
    onOpen,
    onRequestDelete,
  }: {
    roles: readonly RoleRecord[]
    loading: boolean
    canDelete: (role: RoleRecord) => boolean
    onOpen: (role: RoleRecord) => void
    onRequestDelete: (roleId: string) => void
  } = $props()

  function grantedSummary(role: RoleRecord): string {
    const granted = Object.entries(role.permissions ?? {})
      .filter(([, value]) => value === true)
      .map(([key]) => permissionFlagLabel(key))
    if (granted.length === 0) return "No console permissions"
    return granted.length <= 2 ? granted.join(", ") : `${granted.slice(0, 2).join(", ")} +${granted.length - 2}`
  }
</script>

<DataTable {loading} empty={roles.length === 0} emptyMessage="No roles configured. Create a role to get started." columns={5}>
  {#snippet header()}
    <tr>
      <th>Name</th>
      <th>Applies to</th>
      <th>Permissions</th>
      <th>Type</th>
      <th class="w-12"></th>
    </tr>
  {/snippet}

  {#each roles as role (role.id)}
    <tr
      class="cursor-pointer hover:bg-[color-mix(in_srgb,var(--ellmgate-primary)_6%,transparent)] transition-colors"
      onclick={() => onOpen(role)}
    >
      <td>
        <div class="flex items-center gap-3">
          <div class="w-8 h-8 rounded-full flex items-center justify-center shrink-0 {role.isSystem ? 'bg-[color-mix(in_srgb,var(--ellmgate-accent)_14%,transparent)]' : 'bg-[color-mix(in_srgb,var(--ellmgate-text-secondary)_14%,transparent)]'}">
            <ShieldCheck class="w-4 h-4 {role.isSystem ? 'text-[var(--ellmgate-accent)]' : 'text-[var(--ellmgate-text-secondary)]'}" />
          </div>
          <div class="min-w-0">
            <div class="font-medium text-[var(--ellmgate-text)] truncate">{role.name}</div>
            {#if builtInRoleDescription(role)}
              <div class="text-xs text-[var(--ellmgate-text-secondary)]">{builtInRoleDescription(role)}</div>
            {/if}
          </div>
        </div>
      </td>
      <td class="text-sm text-[var(--ellmgate-text-secondary)]">{appliesToSummary(role)}</td>
      <td class="text-sm text-[var(--ellmgate-text-secondary)]">{grantedSummary(role)}</td>
      <td>
        <Badge variant={role.isSystem ? "purple" : "gray"}>{role.isSystem ? "System" : "Custom"}</Badge>
      </td>
      <td class="text-right">
        {#if !role.isSystem && canDelete(role)}
          <button
            type="button"
            class="btn-ghost-destructive p-1.5"
            onclick={(e) => { e.stopPropagation(); onRequestDelete(role.id) }}
            title="Delete role"
            aria-label="Delete role {role.name}"
          >
            <Trash2 class="h-4 w-4" />
          </button>
        {/if}
      </td>
    </tr>
  {/each}
</DataTable>
