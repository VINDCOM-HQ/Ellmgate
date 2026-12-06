<script lang="ts">
  import { GATEWAY_ADMIN_GOVERNANCE_BLOCKED_CONTROLS, GATEWAY_ADMIN_GOVERNANCE_COPY } from "#lib/utils/gateway-admin-governance.ts"
  import { budgetScopeLabel, type BudgetScopeNames } from "#lib/gateway-budget-form.ts"
  import type { DepartmentRow, GatewayBudgetForm, GatewayBudgetPolicyRow, IntegrationKeyOption, RoleRow, UserRow } from "./usage-types.ts"

  let {
    permissionFlags,
    gatewayBudgetForm = $bindable(),
    gatewayBudgetPolicies,
    integrationKeyOptions,
    roles,
    departments,
    users,
    saveGatewayBudgetPolicy,
    deleteGatewayBudgetPolicy,
  }: {
    permissionFlags: Readonly<Record<string, boolean>>
    gatewayBudgetForm: GatewayBudgetForm
    gatewayBudgetPolicies: readonly GatewayBudgetPolicyRow[]
    integrationKeyOptions: readonly IntegrationKeyOption[]
    roles: readonly RoleRow[]
    departments: readonly DepartmentRow[]
    users: readonly UserRow[]
    saveGatewayBudgetPolicy: () => void
    deleteGatewayBudgetPolicy: (id: string) => Promise<void>
  } = $props()

  const names = $derived<BudgetScopeNames>({
    users: new Map(users.map((user) => [user.id, user.displayName || user.email])),
    roles: new Map(roles.map((role) => [role.id, role.name])),
    departments: new Map(departments.map((department) => [department.id, department.name])),
    keys: new Map(integrationKeyOptions.map((key) => [key.id, key.label])),
  })
</script>

<div class="space-y-4" data-testid="usage-gateway-request-count-budgets">
  <p class="text-sm text-[var(--ellmgate-text-secondary)]" data-testid="usage-gateway-budgets-every-caller">
    Budgets cover every caller: integration keys, people signed in to the WebUI, and the TUI, Desktop app and VS Code extension. Each request reserves against every matching budget and token limit before it reaches the model, including streamed chat, Responses and embeddings.
  </p>
  <p class="text-sm text-[var(--ellmgate-text-secondary)]" data-testid="usage-gateway-budgets-soft">
    A hard limit refuses requests once it is reached. A soft limit lets requests continue: the first request that reaches it in each period carries a budget warning for the client, and the console records an audit event and marks the budget below.
  </p>
  <p class="text-sm text-[var(--ellmgate-text-secondary)]" data-testid="usage-gateway-token-cost-blocked">
    Token and estimated-cost limits require a bounded request and configured model pricing. Unknown usage retains its reservation. Cost limits use estimates, not provider invoices.
  </p>
  {#if permissionFlags.manage_usage}
  <div class="card p-4 space-y-3">
    <h3 class="font-semibold text-[var(--ellmgate-text)]">Save budget policy</h3>
    <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
      <div>
        <label for="gw-budget-scope" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Applies to</label>
        <select id="gw-budget-scope" class="select-field" bind:value={gatewayBudgetForm.scopeType}>
          <option value="tenant">Everyone</option>
          <option value="user">A user</option>
          <option value="role">A role</option>
          <option value="department">A department and its sub-departments</option>
          <option value="integration_key">An integration key</option>
        </select>
      </div>
      {#if gatewayBudgetForm.scopeType === "integration_key"}
      <div>
        <label for="gw-budget-key" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Integration key</label>
        <select id="gw-budget-key" class="select-field" bind:value={gatewayBudgetForm.integrationAccessKeyId}>
          <option value="">Select key...</option>
          {#each integrationKeyOptions as key}
            <option value={key.id}>{key.label}</option>
          {/each}
        </select>
      </div>
      {:else if gatewayBudgetForm.scopeType === "user"}
      <div>
        <label for="gw-budget-user" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">User</label>
        <select id="gw-budget-user" class="select-field" bind:value={gatewayBudgetForm.userId}>
          <option value="">Select user...</option>
          {#each users as user}
            <option value={user.id}>{user.displayName || user.email}</option>
          {/each}
        </select>
      </div>
      {:else if gatewayBudgetForm.scopeType === "role"}
      <div>
        <label for="gw-budget-role" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Role</label>
        <select id="gw-budget-role" class="select-field" bind:value={gatewayBudgetForm.roleId}>
          <option value="">Select role...</option>
          {#each roles as role}
            <option value={role.id}>{role.name}</option>
          {/each}
        </select>
      </div>
      {:else if gatewayBudgetForm.scopeType === "department"}
      <div>
        <label for="gw-budget-department" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Department</label>
        <select id="gw-budget-department" class="select-field" bind:value={gatewayBudgetForm.departmentId}>
          <option value="">Select department...</option>
          {#each departments as department}
            <option value={department.id}>{department.name}</option>
          {/each}
        </select>
      </div>
      {/if}
      <div>
        <label for="gw-budget-period" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Period</label>
        <select id="gw-budget-period" class="select-field" bind:value={gatewayBudgetForm.periodType}>
          <option value="daily">Daily</option>
          <option value="monthly">Monthly</option>
        </select>
      </div>
      <div>
        <label for="gw-budget-limit" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Request limit (optional)</label>
        <input id="gw-budget-limit" type="text" inputmode="numeric" class="input-field w-full" bind:value={gatewayBudgetForm.requestLimit} placeholder="No request limit" />
      </div>
      <div>
        <label for="gw-budget-token-limit" class="block text-xs font-medium mb-1">Token limit (optional)</label>
        <input id="gw-budget-token-limit" type="text" inputmode="numeric" class="input-field w-full" bind:value={gatewayBudgetForm.tokenLimit} placeholder="No token limit" />
      </div>
      <div>
        <label for="gw-budget-cost-limit" class="block text-xs font-medium mb-1">Estimated cost limit in USD (optional)</label>
        <input id="gw-budget-cost-limit" type="text" inputmode="decimal" class="input-field w-full" bind:value={gatewayBudgetForm.costUsd} placeholder="No cost limit" />
      </div>
      <div>
        <label for="gw-budget-provider" class="block text-xs font-medium mb-1">Provider ID (optional)</label>
        <input id="gw-budget-provider" class="input-field w-full" bind:value={gatewayBudgetForm.provider} placeholder="All providers" />
      </div>
      <div>
        <label for="gw-budget-model" class="block text-xs font-medium mb-1">Model ID (optional)</label>
        <input id="gw-budget-model" class="input-field w-full" bind:value={gatewayBudgetForm.model} placeholder="All models" />
      </div>
      <div class="flex items-end gap-4">
        <label class="flex items-center gap-2 text-sm">
          <input type="checkbox" bind:checked={gatewayBudgetForm.hardLimitEnabled} />
          Hard limit (refuse requests once reached)
        </label>
        <label class="flex items-center gap-2 text-sm">
          <input type="checkbox" bind:checked={gatewayBudgetForm.enabled} />
          Enabled
        </label>
      </div>
    </div>
    <button class="btn-primary" type="button" onclick={() => void saveGatewayBudgetPolicy()}>Save budget policy</button>
  </div>
  {/if}
  <div class="card overflow-hidden">
    <div class="overflow-x-auto">
      <table class="data-table w-full text-left text-sm">
        <thead>
          <tr>
            <th class="px-4 py-3">Applies to</th>
            <th class="px-4 py-3">Period</th>
            <th class="px-4 py-3">Request limit</th>
            <th class="px-4 py-3">Token limit</th>
            <th class="px-4 py-3">Estimated USD limit</th>
            <th class="px-4 py-3">Model scope</th>
            <th class="px-4 py-3">Limit type</th>
            <th class="px-4 py-3">Status</th>
            <th class="px-4 py-3">Actions</th>
          </tr>
        </thead>
        <tbody>
          {#each gatewayBudgetPolicies as policy}
            <tr>
              <td class="px-4 py-2">{budgetScopeLabel(policy, names)}</td>
              <td class="px-4 py-2 capitalize">{policy.periodType}</td>
              <td class="px-4 py-2">{policy.requestLimit ?? "None"}</td>
              <td class="px-4 py-2">{policy.tokenLimit ?? "None"}</td>
              <td class="px-4 py-2">{policy.estimatedCostLimitMicroCents == null ? "None" : (policy.estimatedCostLimitMicroCents / 100_000_000).toFixed(4)}</td>
              <td class="px-4 py-2">{policy.provider ?? "*"}/{policy.model ?? "*"}</td>
              <td class="px-4 py-2">{policy.hardLimitEnabled ? "Hard" : "Soft"}</td>
              <td class="px-4 py-2" data-testid="usage-gateway-budget-status">
                {#if !policy.enabled}
                  Disabled
                {:else if policy.softLimitReachedAt}
                  <span class="text-[var(--ellmgate-warning)]">Soft limit reached {new Date(policy.softLimitReachedAt).toLocaleString()}</span>
                {:else}
                  Enabled
                {/if}
              </td>
              <td class="px-4 py-2">
                {#if permissionFlags.manage_usage}<button class="btn-ghost" type="button" onclick={() => void deleteGatewayBudgetPolicy(policy.id)}>Delete</button>{:else}Read only{/if}
              </td>
            </tr>
          {:else}
            <tr>
              <td class="px-4 py-6 text-[var(--ellmgate-text-secondary)]" colspan="9">No Gateway budget policies yet.</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  </div>
  <div class="card p-4 space-y-2" data-testid="usage-gateway-blocked-controls">
    <h3 class="font-semibold text-[var(--ellmgate-text)]">Gateway capabilities not available in this edition</h3>
    <p class="text-sm text-[var(--ellmgate-text-secondary)]">{GATEWAY_ADMIN_GOVERNANCE_COPY.blockedControls}</p>
    <ul class="text-sm text-[var(--ellmgate-text-secondary)] list-disc pl-5">
      {#each GATEWAY_ADMIN_GOVERNANCE_BLOCKED_CONTROLS as item}
        <li>{item.label}: {item.posture}</li>
      {/each}
    </ul>
  </div>
</div>
