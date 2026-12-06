<script lang="ts">
  import EmptyState from "#lib/components/EmptyState.svelte"
  import { Gauge, Plus } from "@lucide/svelte"
  import { tokenLimitStatus } from "#lib/token-limit-form.ts"
  import { formatCost, formatTokens } from "#lib/utils/usage-metrics.ts"
  import type { DepartmentRow, RoleRow, TokenLimitRow } from "./usage-types.ts"

  let { permissionFlags, limits, roles, departments, sheetOpen = $bindable(), editingLimitId = $bindable(), resetLimitForm, editLimit, deleteLimit }: { permissionFlags: Readonly<Record<string, boolean>>; limits: readonly TokenLimitRow[]; roles: readonly RoleRow[]; departments: readonly DepartmentRow[]; sheetOpen: boolean; editingLimitId: string | null; resetLimitForm: () => void; editLimit: (limit: TokenLimitRow) => void; deleteLimit: (id: string) => Promise<void> } = $props()
</script>

{#if permissionFlags.manage_usage}
<div class="flex justify-end">
  <button
    onclick={() => { resetLimitForm(); editingLimitId = null; sheetOpen = true }}
    class="btn-primary flex items-center gap-2"
  >
    <Plus class="h-4 w-4" />
    Add Limit
  </button>
</div>
{/if}

<div class="card overflow-hidden mt-4">
  <div class="overflow-x-auto">
    <table class="data-table w-full text-left text-sm">
      <thead>
        <tr>
          <th class="px-4 py-3">Name</th>
          <th class="px-4 py-3">Type</th>
          <th class="px-4 py-3">Target</th>
          <th class="px-4 py-3">Period</th>
          <th class="px-4 py-3">Caps</th>
          <th class="px-4 py-3">Status</th>
          <th class="px-4 py-3">Actions</th>
        </tr>
      </thead>
      <tbody>
        {#each limits as limit}
          <tr class="text-[var(--ellmgate-text)]">
            <td class="px-4 py-2 font-medium">{limit.name}</td>
            <td class="px-4 py-2">
              <span class="badge {limit.limitType === 'tokens' ? 'badge-blue' : limit.limitType === 'cost' ? 'badge-green' : 'badge-purple'}">
                {limit.limitType === 'tokens' ? 'Token' : limit.limitType === 'cost' ? 'Cost' : 'Both'}
              </span>
            </td>
            <td class="px-4 py-2 capitalize">{limit.target}{limit.roleId ? ` (${roles.find(r => r.id === limit.roleId)?.name ?? "..."})` : ""}{limit.departmentId ? ` (${departments.find(d => d.id === limit.departmentId)?.name ?? "..."})` : ""}</td>
            <td class="px-4 py-2 capitalize">{limit.period}</td>
            <td class="px-4 py-2 text-xs">
              {#if limit.maxTokens}<span>{formatTokens(limit.maxTokens)} tokens</span>{/if}
              {#if limit.maxTokens && limit.maxCostMicroCents}<br />{/if}
              {#if limit.maxCostMicroCents}<span>{formatCost(limit.maxCostMicroCents)}</span>{/if}
            </td>
            <td class="px-4 py-2">
              <span class="badge {tokenLimitStatus(limit) === 'Active' ? 'badge-green' : 'badge-gray'}">{tokenLimitStatus(limit)}</span>
            </td>
            <td class="px-4 py-2">
              <div class="flex gap-2">
                {#if permissionFlags.manage_usage}
                <button onclick={() => editLimit(limit)} class="btn-ghost">Edit</button>
                <button onclick={() => deleteLimit(limit.id)} class="btn-ghost-destructive">Delete</button>
                {:else}<span>Read only</span>{/if}
              </div>
            </td>
          </tr>
        {:else}
          <EmptyState icon={Gauge} colspan={7} title="No token limits configured" message="Add a limit to cap token spend per user or department." />
        {/each}
      </tbody>
    </table>
  </div>
</div>
