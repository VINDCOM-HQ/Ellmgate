<script lang="ts">
  import { onMount } from "svelte"
  import { Plus, Trash2 } from "@lucide/svelte"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { confirmDialog } from "#lib/dialogs.svelte.ts"
  import DataTable from "#lib/components/DataTable.svelte"
  import { DepartmentIdpRules, IDP_RULES_LOCKED_TEXT } from "#lib/department-idp-rules.ts"
  import LicenseFeatureGate from "#lib/components/LicenseFeatureGate.svelte"
  import { isFeatureLicensed, toFeatureAccess } from "#lib/license-feature-ui.ts"

  interface DepartmentOption {
    id: string
    name: string
    code: string
    status: string
  }

  interface IdpRule {
    id: string
    departmentId: string
    idpGroupId: string
    priority: number
    enabled: boolean
  }

  let {
    departments,
    canManage: canManageDepartments,
    access,
  }: {
    departments: DepartmentOption[]
    canManage: boolean
    access: string | undefined
  } = $props()

  const ruleAccess = $derived(toFeatureAccess(access, "needs_enterprise"))
  const licensed = $derived(isFeatureLicensed(ruleAccess))
  const canManage = $derived(canManageDepartments && licensed)

  let rules = $state<IdpRule[]>([])
  let loading = $state(true)
  let busyRuleId = $state<string | null>(null)
  let priorityDrafts = $state<Record<string, string>>({})
  let newRule = $state({ departmentId: "", idpGroupId: "", priority: "0" })

  const orderedRules = $derived(DepartmentIdpRules.ordered(rules))
  const activeDepartments = $derived(departments.filter((department) => department.status === "active"))

  function departmentLabel(departmentId: string): string {
    const department = departments.find((candidate) => candidate.id === departmentId)
    return department ? `${department.name} (${department.code})` : "Unknown department"
  }

  async function loadRules() {
    loading = true
    try {
      const response = await consoleFetch("/api/v1/department-idp-rules")
      if (response.ok) {
        const body = await response.json()
        rules = body.data ?? []
        priorityDrafts = {}
      } else {
        addToast("Failed to load IdP group rules.", "error")
      }
    } catch {
      addToast("Failed to load IdP group rules.", "error")
    } finally {
      loading = false
    }
  }

  onMount(() => {
    if (licensed) void loadRules()
    else loading = false
  })

  async function failureMessage(response: Response, fallback: string): Promise<string> {
    return errorMessageOf(await response.json().catch(() => null), fallback)
  }

  async function changeRule(rule: IdpRule, change: { enabled?: boolean; priority?: number }) {
    busyRuleId = rule.id
    try {
      const response = await consoleFetch(`/api/v1/department-idp-rules/${rule.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(change),
      })
      if (response.ok) {
        const body = await response.json()
        rules = rules.map((candidate) => (candidate.id === rule.id ? { ...candidate, ...body.data } : candidate))
        priorityDrafts = Object.fromEntries(Object.entries(priorityDrafts).filter(([id]) => id !== rule.id))
        addToast("IdP group rule updated.")
      } else {
        addToast(await failureMessage(response, "Failed to update the IdP group rule."), "error")
      }
    } catch {
      addToast("Failed to update the IdP group rule.", "error")
    } finally {
      busyRuleId = null
    }
  }

  async function savePriority(rule: IdpRule) {
    const draft = priorityDrafts[rule.id]
    if (draft === undefined) return
    const priority = DepartmentIdpRules.priorityFromInput(draft)
    if (priority === null) {
      addToast(`Priority must be a whole number from 0 to ${DepartmentIdpRules.MAX_PRIORITY}.`, "error")
      return
    }
    if (priority === rule.priority) return
    await changeRule(rule, { priority })
  }

  async function deleteRule(rule: IdpRule) {
    const confirmed = await confirmDialog({
      title: "Delete IdP group rule",
      message: `Delete the rule that places members of "${rule.idpGroupId}" in ${departmentLabel(rule.departmentId)}? People it assigned keep their department until they next sign in; then, unless another rule matches, it is removed.`,
      confirmLabel: "Delete rule",
    })
    if (!confirmed) return
    busyRuleId = rule.id
    try {
      const response = await consoleFetch(`/api/v1/department-idp-rules/${rule.id}`, { method: "DELETE" })
      if (response.ok) {
        rules = rules.filter((candidate) => candidate.id !== rule.id)
        addToast("IdP group rule deleted.")
      } else {
        addToast(await failureMessage(response, "Failed to delete the IdP group rule."), "error")
      }
    } catch {
      addToast("Failed to delete the IdP group rule.", "error")
    } finally {
      busyRuleId = null
    }
  }

  async function createRule() {
    const priority = DepartmentIdpRules.priorityFromInput(newRule.priority)
    if (!newRule.departmentId || newRule.idpGroupId.trim() === "" || priority === null) {
      addToast("Choose a department, enter an IdP group ID and a whole number priority.", "error")
      return
    }
    const response = await consoleFetch("/api/v1/department-idp-rules", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ departmentId: newRule.departmentId, idpGroupId: newRule.idpGroupId.trim(), priority, enabled: true }),
    }).catch(() => null)
    if (response?.ok) {
      newRule = { departmentId: "", idpGroupId: "", priority: "0" }
      addToast("IdP group rule added.")
      await loadRules()
    } else {
      addToast(response ? await failureMessage(response, "Failed to add the IdP group rule.") : "Network error.", "error")
    }
  }
</script>

<div class="card p-6 space-y-4">
  <div>
    <h2 class="text-xs font-semibold uppercase tracking-widest text-[var(--ellmgate-text-secondary)]">IdP group rules</h2>
    <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-1">
      When a person signs in through the identity provider, the enabled rule with the lowest priority number that matches one of their groups sets their primary department.
    </p>
  </div>

  {#if canManageDepartments && !licensed}
    <LicenseFeatureGate access={ruleAccess} featureLabel={IDP_RULES_LOCKED_TEXT} compact />
  {:else if !licensed}
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">{IDP_RULES_LOCKED_TEXT}</p>
  {/if}

  {#if canManage}
    <div class="grid grid-cols-1 md:grid-cols-[1fr_1fr_8rem_auto] gap-3 items-end">
      <div>
        <label for="idp-rule-department" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Department</label>
        <select id="idp-rule-department" class="select-field w-full" bind:value={newRule.departmentId}>
          <option value="">Choose a department</option>
          {#each activeDepartments as department}
            <option value={department.id}>{department.name} ({department.code})</option>
          {/each}
        </select>
      </div>
      <div>
        <label for="idp-rule-group" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">IdP group ID</label>
        <input id="idp-rule-group" class="input-field w-full" maxlength="255" bind:value={newRule.idpGroupId} />
      </div>
      <div>
        <label for="idp-rule-priority" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Priority</label>
        <input id="idp-rule-priority" class="input-field w-full" inputmode="numeric" bind:value={newRule.priority} />
      </div>
      <button class="btn-primary flex items-center gap-2" onclick={createRule}>
        <Plus class="h-4 w-4" />
        Add rule
      </button>
    </div>
  {/if}

  {#if licensed}
    <DataTable {loading} empty={rules.length === 0} emptyMessage="No IdP group rules configured." columns={canManage ? 5 : 4}>
      {#snippet header()}
        <tr>
          <th>IdP group</th>
          <th>Department</th>
          <th>Priority</th>
          <th>Enabled</th>
          {#if canManage}
            <th>Actions</th>
          {/if}
        </tr>
      {/snippet}

      {#each orderedRules as rule (rule.id)}
        <tr>
          <td class="font-mono text-xs">{rule.idpGroupId}</td>
          <td class="text-sm">{departmentLabel(rule.departmentId)}</td>
          <td>
            {#if canManage}
              <input
                class="input-field w-24 text-sm"
                inputmode="numeric"
                aria-label="Priority for {rule.idpGroupId}"
                value={priorityDrafts[rule.id] ?? String(rule.priority)}
                disabled={busyRuleId === rule.id}
                oninput={(e) => { priorityDrafts = { ...priorityDrafts, [rule.id]: e.currentTarget.value } }}
                onchange={() => savePriority(rule)}
              />
            {:else}
              <span class="tabular-nums">{rule.priority}</span>
            {/if}
          </td>
          <td>
            <button
              type="button"
              role="switch"
              aria-checked={rule.enabled}
              aria-label="Enable the rule for {rule.idpGroupId}"
              class="toggle {rule.enabled ? 'toggle-on' : 'toggle-off'}"
              class:opacity-50={!canManage || busyRuleId === rule.id}
              disabled={!canManage || busyRuleId === rule.id}
              onclick={() => changeRule(rule, { enabled: !rule.enabled })}
            >
              <span class="toggle-dot {rule.enabled ? 'translate-x-6' : 'translate-x-1'}"></span>
            </button>
          </td>
          {#if canManage}
            <td>
              <button class="btn-ghost-destructive" disabled={busyRuleId === rule.id} onclick={() => deleteRule(rule)}>
                <Trash2 class="h-3 w-3" />
                Delete
              </button>
            </td>
          {/if}
        </tr>
      {/each}
    </DataTable>
  {/if}
</div>
