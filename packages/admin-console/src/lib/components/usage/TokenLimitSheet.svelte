<script lang="ts">
  import Sheet from "#lib/components/Sheet.svelte"
  import type { TokenLimitFormValues } from "#lib/token-limit-form.ts"
  import type { DepartmentRow, RoleRow } from "./usage-types.ts"

  let { sheetOpen = $bindable(), editingLimitId = $bindable(), limitForm = $bindable(), roles, departments, saveLimit }: { sheetOpen: boolean; editingLimitId: string | null; limitForm: TokenLimitFormValues; roles: readonly RoleRow[]; departments: readonly DepartmentRow[]; saveLimit: () => Promise<void> } = $props()
</script>

<Sheet bind:open={sheetOpen} title={editingLimitId ? "Edit Limit" : "Add Limit"} width="lg">
  {#snippet content()}
    <div class="px-6 py-5 space-y-4">
      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label for="limit-name" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Name</label>
          <input id="limit-name" type="text" bind:value={limitForm.name} placeholder="Monthly Global Cap" class="input-field w-full" />
        </div>
        <div>
          <label for="limit-target" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Target</label>
          <select id="limit-target" bind:value={limitForm.target} class="select-field">
            <option value="global">Global</option>
            <option value="role">Role</option>
            <option value="department">Department</option>
          </select>
        </div>
      </div>

      {#if limitForm.target === "role"}
        <div>
          <label for="limit-role" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Role</label>
          <select id="limit-role" bind:value={limitForm.roleId} class="select-field">
            <option value="">Select role...</option>
            {#each roles as role}
              <option value={role.id}>{role.name}</option>
            {/each}
          </select>
        </div>
      {/if}

      {#if limitForm.target === "department"}
        <div>
          <label for="limit-department" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Department</label>
          <select id="limit-department" bind:value={limitForm.departmentId} class="select-field">
            <option value="">Select department...</option>
            {#each departments as department}
              <option value={department.id}>{department.name} ({department.code})</option>
            {/each}
          </select>
        </div>
      {/if}

      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label for="limit-period" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Period</label>
          <select id="limit-period" bind:value={limitForm.period} class="select-field">
            <option value="daily">Daily</option>
            <option value="monthly">Monthly</option>
          </select>
        </div>
        <div>
          <label for="limit-type" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Limit Type</label>
          <select id="limit-type" bind:value={limitForm.limitType} class="select-field">
            <option value="tokens">Token Usage</option>
            <option value="cost">Cost (Spend)</option>
            <option value="both">Both</option>
          </select>
        </div>
      </div>

      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        {#if limitForm.limitType === "tokens" || limitForm.limitType === "both"}
          <div>
            <label for="limit-max-tokens" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Max Tokens</label>
            <input id="limit-max-tokens" type="text" inputmode="numeric" bind:value={limitForm.maxTokens} placeholder="1000000" class="input-field w-full" />
          </div>
        {/if}
        {#if limitForm.limitType === "cost" || limitForm.limitType === "both"}
          <div>
            <label for="limit-max-cost" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Max Cost (USD)</label>
            <input id="limit-max-cost" type="text" inputmode="decimal" bind:value={limitForm.maxCostUsd} placeholder="50.00" class="input-field w-full" />
          </div>
        {/if}
      </div>

      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label for="limit-start-date" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Start (UTC)</label>
          <input id="limit-start-date" type="datetime-local" bind:value={limitForm.startsAt} class="input-field w-full" />
        </div>
        <div>
          <label for="limit-end-date" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">End (UTC, optional; clear to remove)</label>
          <input id="limit-end-date" type="datetime-local" bind:value={limitForm.endsAt} class="input-field w-full" />
        </div>
      </div>

      <div class="flex items-center gap-2">
        <input type="checkbox" id="limitEnabled" bind:checked={limitForm.enabled} class="rounded" />
        <label for="limitEnabled" class="text-sm text-[var(--ellmgate-text)]">Enabled</label>
      </div>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="flex items-center gap-3 px-6 py-4">
      <button class="btn-primary" onclick={saveLimit}>Save</button>
      <button class="btn-ghost" onclick={() => { sheetOpen = false; editingLimitId = null }}>Cancel</button>
    </div>
  {/snippet}
</Sheet>
