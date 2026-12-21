<script lang="ts">
  import { onDestroy, onMount } from "svelte"
  import { beforeNavigate, goto } from "$app/navigation"
  import { page } from "$app/state"
  import { z } from "zod"
  import { Trash2 } from "@lucide/svelte"
  import ConfigurationEditorPage from "#lib/components/ConfigurationEditorPage.svelte"
  import ConfirmDialog from "#lib/components/ConfirmDialog.svelte"
  import BudgetMeterBar from "#lib/components/usage/BudgetMeterBar.svelte"
  import { allPages } from "#lib/console-pages.ts"
  import { consoleFetch, readConsoleData } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { clearBreadcrumbLabel, setBreadcrumbLabel } from "#lib/stores/breadcrumb-label.svelte.ts"
  import { USAGE_DOCS, USAGE_LIMITS_READ_ONLY } from "#lib/components/usage/usage-copy.ts"
  import {
    DepartmentRowSchema,
    GatewayBudgetPolicyRowSchema,
    RoleRowSchema,
    UserRowSchema,
    type GatewayBudgetPolicyRow,
  } from "#lib/components/usage/usage-types.ts"
  import {
    budgetFormFromPolicy,
    budgetPolicyBody,
    budgetScopeLabel,
    emptyBudgetForm,
    isBudgetScopeType,
    sameBudgetTarget,
    type BudgetFormValues,
    type BudgetScopeNames,
  } from "#lib/gateway-budget-form.ts"
  import { budgetMeters, budgetModelScope, budgetPeriodLabel, budgetStatus } from "#lib/gateway-budget-view.ts"

  const LIST_HREF = "/usage?tab=gateway-budgets"
  const IntegrationKeyOptionSchema = z.object({ id: z.string(), label: z.string().nullish() })
  const hint = "mt-1 text-xs text-[var(--ellmgate-text-secondary)]"
  const label = "mb-1 block text-sm font-medium text-[var(--ellmgate-text)]"

  let { policyId = null, integrationKeyId = null }: { policyId?: string | null; integrationKeyId?: string | null } = $props()

  let loading = $state(true)
  let loadError = $state("")
  let saving = $state(false)
  let deleting = $state(false)
  let confirmingDelete = $state(false)
  let formError = $state("")
  let form = $state<BudgetFormValues>(emptyBudgetForm())
  let baseline = $state("")
  let policies = $state<GatewayBudgetPolicyRow[]>([])
  let names = $state<BudgetScopeNames>({ users: new Map(), roles: new Map(), departments: new Map(), keys: new Map() })

  const saved = $derived(policyId ? (policies.find((policy) => policy.id === policyId) ?? null) : null)
  const canManage = $derived(page.data.permissionFlags?.manage_usage === true)
  const snapshot = $derived(JSON.stringify(form))
  const dirty = $derived(!loading && !loadError && canManage && snapshot !== baseline)
  const scopeLabel = $derived(saved ? budgetScopeLabel(saved, names) : "")
  const title = $derived(policyId ? scopeLabel || "Gateway budget" : "Add gateway budget")
  const status = $derived(saved ? budgetStatus(saved) : null)
  const meters = $derived(saved ? budgetMeters(saved) : [])
  const replaces = $derived(policyId ? null : (policies.find((policy) => sameBudgetTarget(policy, form)) ?? null))
  const sections = $derived([
    ...(policyId ? [{ id: "overview", label: "This period" }] : []),
    { id: "scope", label: "Applies to" },
    { id: "limits", label: "Limits" },
    { id: "enforcement", label: "Enforcement" },
  ])
  const subjectOptions = $derived(
    form.scopeType === "user" ? { field: "userId" as const, label: "User", entries: names.users }
    : form.scopeType === "role" ? { field: "roleId" as const, label: "Role", entries: names.roles }
    : form.scopeType === "department" ? { field: "departmentId" as const, label: "Department", entries: names.departments }
    : form.scopeType === "integration_key" ? { field: "integrationAccessKeyId" as const, label: "Integration key", entries: names.keys }
    : null,
  )
  const breadcrumbPath = page.url.pathname

  beforeNavigate((navigation) => {
    if (saving) {
      navigation.cancel()
      return
    }
    if (navigation.to?.url.pathname === page.url.pathname && !navigation.willUnload) return
    if (!dirty) return
    if (navigation.type === "leave" || !window.confirm("Discard unsaved changes to this budget?")) navigation.cancel()
  })

  async function optionalMap<T extends { id: string }>(url: string, schema: z.ZodType<T>, name: (row: T) => string): Promise<Map<string, string>> {
    try {
      const rows = await readConsoleData(await allPages(url), z.array(schema), "Request failed")
      return new Map(rows.map((row) => [row.id, name(row)]))
    } catch {
      return new Map()
    }
  }

  async function load() {
    loading = true
    loadError = ""
    try {
      const [policyRows, users, roles, departments, keys] = await Promise.all([
        consoleFetch("/api/v1/gateway-budget-policies").then((response) =>
          readConsoleData(response, z.array(GatewayBudgetPolicyRowSchema), "Budgets could not be loaded"),
        ),
        optionalMap("/api/v1/users", UserRowSchema, (user) => user.displayName || user.email),
        optionalMap("/api/v1/roles", RoleRowSchema, (role) => role.name),
        optionalMap("/api/v1/departments", DepartmentRowSchema, (department) => department.name),
        optionalMap("/api/v1/integration-access-keys", IntegrationKeyOptionSchema, (key) => key.label ?? key.id),
      ])
      policies = policyRows
      names = { users, roles, departments, keys }
      const current = policyId ? policyRows.find((policy) => policy.id === policyId) : null
      if (policyId && !current) throw new Error("not found")
      form = current ? budgetFormFromPolicy(current) : emptyBudgetForm(integrationKeyId)
      setBreadcrumbLabel(breadcrumbPath, current ? budgetScopeLabel(current, names) : "Add gateway budget")
      baseline = JSON.stringify(form)
    } catch {
      loadError = "This budget could not be loaded. Retry, or go back to the list."
    } finally {
      loading = false
    }
  }

  onMount(load)
  onDestroy(() => clearBreadcrumbLabel(breadcrumbPath))

  function update(patch: Partial<BudgetFormValues>) {
    form = { ...form, ...patch }
    formError = ""
  }

  function chooseScope(value: string) {
    update({ scopeType: isBudgetScopeType(value) ? value : "tenant" })
  }

  async function save() {
    if (!canManage || saving) return
    let body: Record<string, unknown>
    try {
      body = budgetPolicyBody(form)
    } catch (error) {
      formError = error instanceof Error ? error.message : "Invalid budget limits"
      return
    }
    saving = true
    formError = ""
    try {
      const response = await consoleFetch("/api/v1/gateway-budget-policies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
      if (!response.ok) {
        formError = errorMessageOf(await response.json().catch(() => ({})), "Failed to save Gateway budget.")
        return
      }
      addToast("Gateway budget saved.", "success")
      baseline = snapshot
      saving = false
      await goto(LIST_HREF)
    } catch {
      formError = "Could not reach the server. Try again."
    } finally {
      saving = false
    }
  }

  async function remove() {
    if (!policyId || deleting) return
    deleting = true
    try {
      const response = await consoleFetch(`/api/v1/gateway-budget-policies/${encodeURIComponent(policyId)}`, { method: "DELETE" })
      if (!response.ok) {
        addToast("Failed to delete budget policy.", "error")
        return
      }
      addToast("Budget policy deleted.", "success")
      baseline = snapshot
      await goto(LIST_HREF)
    } catch {
      addToast("Failed to delete budget policy.", "error")
    } finally {
      deleting = false
      confirmingDelete = false
    }
  }
</script>

<svelte:head><title>{title} - {page.data.branding?.appName ?? "Admin Console"}</title></svelte:head>

<ConfigurationEditorPage
  {title}
  backHref={LIST_HREF}
  {dirty}
  sections={loading || loadError ? [] : sections}
  description={canManage ? "Cap requests, tokens or estimated cost for a daily or monthly period." : USAGE_LIMITS_READ_ONLY}
>
  {#snippet content(active: string)}
    {#if loading}
      <p role="status" class="px-6 py-5 text-sm text-[var(--ellmgate-text-secondary)]">Loading budget…</p>
    {:else if loadError}
      <div role="alert" class="space-y-4 px-6 py-5">
        <p class="text-sm">{loadError}</p>
        <button type="button" class="btn-secondary" onclick={load}>Retry</button>
      </div>
    {:else}
      <fieldset disabled={!canManage || saving || deleting} class="min-w-0 px-6 py-5">
        {#if saved && status}
          <div class="space-y-5" data-section="overview" hidden={active !== "overview"}>
            <div class="flex flex-wrap items-center gap-3">
              <span class="badge badge-{status.tone}">
                <span class="status-dot" data-tone={status.tone === "gray" ? undefined : status.tone} aria-hidden="true"></span>
                {status.label}
              </span>
              <span class="badge {saved.hardLimitEnabled ? 'badge-blue' : 'badge-gray'}">{saved.hardLimitEnabled ? "Hard limit" : "Soft limit"}</span>
              <span class="text-sm text-[var(--ellmgate-text-secondary)]">
                {budgetPeriodLabel(saved.periodType)}{saved.usage ? ` · since ${new Date(saved.usage.periodStart).toLocaleString(undefined, { timeZone: "UTC", dateStyle: "medium", timeStyle: "short" })} UTC` : ""}
              </span>
            </div>
            {#if status.detail}<p class="text-sm text-[var(--ellmgate-text-secondary)]">{status.detail}</p>{/if}
            <div class="grid max-w-2xl gap-4">
              {#each meters as meter (meter.kind)}
                <BudgetMeterBar {meter} />
              {/each}
            </div>
            {#if !saved.usage}
              <p class="text-xs text-[var(--ellmgate-text-secondary)]">Usage for this period is not available right now.</p>
            {/if}
          </div>
        {/if}

        <div class="space-y-5" data-section="scope" hidden={active !== "scope"}>
          {#if saved}
            <dl class="grid max-w-2xl grid-cols-[9rem_minmax(0,1fr)] gap-x-4 gap-y-3 text-sm">
              <dt class="text-[var(--ellmgate-text-secondary)]">Applies to</dt>
              <dd class="text-[var(--ellmgate-text)]">{scopeLabel}</dd>
              <dt class="text-[var(--ellmgate-text-secondary)]">Provider and model</dt>
              <dd class="font-mono text-xs text-[var(--ellmgate-text)]">{budgetModelScope(saved) ?? "All providers and models"}</dd>
            </dl>
            <p class={hint}>These identify the budget. To cover someone or something else, add a new budget.</p>
          {:else}
            <div class="grid max-w-2xl grid-cols-1 gap-5 md:grid-cols-2">
              <div>
                <label for="gw-budget-scope" class={label}>Applies to</label>
                <select id="gw-budget-scope" class="select-field" value={form.scopeType} onchange={(event) => chooseScope(event.currentTarget.value)}>
                  <option value="tenant">Everyone</option>
                  <option value="user">A user</option>
                  <option value="role">A role</option>
                  <option value="department">A department and its sub-departments</option>
                  <option value="integration_key">An integration key</option>
                </select>
                <p class={hint}>Every caller counts: keys, WebUI and the apps.</p>
              </div>
              {#if subjectOptions}
                {@const field = subjectOptions.field}
                <div>
                  <label for="gw-budget-subject" class={label}>{subjectOptions.label}</label>
                  <select id="gw-budget-subject" class="select-field" value={form[field]} onchange={(event) => update({ [field]: event.currentTarget.value })}>
                    <option value="">Select…</option>
                    {#each [...subjectOptions.entries] as [id, name] (id)}<option value={id}>{name}</option>{/each}
                    {#if form[field] && !subjectOptions.entries.has(form[field])}<option value={form[field]}>{form[field]}</option>{/if}
                  </select>
                </div>
              {/if}
            </div>
            <div class="grid max-w-2xl grid-cols-1 gap-5 md:grid-cols-2">
              <div>
                <label for="gw-budget-provider" class={label}>Provider ID</label>
                <input id="gw-budget-provider" class="input-field w-full font-mono" maxlength="128" placeholder="All providers" value={form.provider} oninput={(event) => update({ provider: event.currentTarget.value })} />
                <p class={hint}>Optional. Empty counts every provider.</p>
              </div>
              <div>
                <label for="gw-budget-model" class={label}>Model ID</label>
                <input id="gw-budget-model" class="input-field w-full font-mono" maxlength="256" placeholder="All models" value={form.model} oninput={(event) => update({ model: event.currentTarget.value })} />
                <p class={hint}>Optional. Empty counts every model.</p>
              </div>
            </div>
          {/if}
        </div>

        <div class="space-y-5" data-section="limits" hidden={active !== "limits"}>
          <p class="text-sm text-[var(--ellmgate-text-secondary)]">Set at least one limit.</p>
          <div class="grid max-w-2xl grid-cols-1 gap-5 md:grid-cols-2">
            <div>
              <label for="gw-budget-period" class={label}>Period</label>
              {#if saved}
                <p id="gw-budget-period" class="text-sm text-[var(--ellmgate-text)]">{budgetPeriodLabel(saved.periodType)}</p>
              {:else}
                <select id="gw-budget-period" class="select-field" value={form.periodType} onchange={(event) => update({ periodType: event.currentTarget.value === "monthly" ? "monthly" : "daily" })}>
                  <option value="daily">Daily</option>
                  <option value="monthly">Monthly</option>
                </select>
              {/if}
              <p class={hint}>Resets at midnight UTC.</p>
            </div>
            <div>
              <label for="gw-budget-limit" class={label}>Request limit</label>
              <input id="gw-budget-limit" type="text" inputmode="numeric" class="input-field w-full font-mono" placeholder="No request limit" value={form.requestLimit} oninput={(event) => update({ requestLimit: event.currentTarget.value })} />
              <p class={hint}>Requests per period.</p>
            </div>
            <div>
              <label for="gw-budget-token-limit" class={label}>Token limit</label>
              <input id="gw-budget-token-limit" type="text" inputmode="numeric" class="input-field w-full font-mono" placeholder="No token limit" value={form.tokenLimit} oninput={(event) => update({ tokenLimit: event.currentTarget.value })} />
              <p class={hint}>Requests without a bounded size are refused.</p>
            </div>
            <div>
              <label for="gw-budget-cost-limit" class={label}>Estimated cost limit (USD)</label>
              <input id="gw-budget-cost-limit" type="text" inputmode="decimal" class="input-field w-full font-mono" placeholder="No cost limit" value={form.costUsd} oninput={(event) => update({ costUsd: event.currentTarget.value })} />
              <p class={hint}>From model pricing, not provider invoices.</p>
            </div>
          </div>
        </div>

        <div class="space-y-5" data-section="enforcement" hidden={active !== "enforcement"}>
          <label class="flex items-start gap-3 text-sm">
            <input id="gw-budget-hard" type="checkbox" class="mt-0.5 rounded" checked={form.hardLimitEnabled} onchange={(event) => update({ hardLimitEnabled: event.currentTarget.checked })} />
            <span>
              <span class="font-medium text-[var(--ellmgate-text)]">Hard limit</span>
              <span class="block text-xs text-[var(--ellmgate-text-secondary)]">
                On: refuse requests once reached. Off: requests continue and the first one each period warns.
                <a href={USAGE_DOCS.softBudgets} target="_blank" rel="noopener noreferrer" class="underline underline-offset-4">Soft budgets</a>
              </span>
            </span>
          </label>
          <label class="flex items-start gap-3 text-sm">
            <input id="gw-budget-enabled" type="checkbox" class="mt-0.5 rounded" checked={form.enabled} onchange={(event) => update({ enabled: event.currentTarget.checked })} />
            <span>
              <span class="font-medium text-[var(--ellmgate-text)]">Enabled</span>
              <span class="block text-xs text-[var(--ellmgate-text-secondary)]">Disabled budgets are kept but not enforced.</span>
            </span>
          </label>
        </div>
      </fieldset>
    {/if}
  {/snippet}
  {#snippet footer()}
    <div class="flex flex-col gap-2 px-6 py-4">
      {#if replaces}
        <p role="status" class="text-sm text-[var(--ellmgate-warning)]">A budget for this already exists. Saving replaces its limits.</p>
      {/if}
      {#if formError}<p role="alert" class="text-sm text-[var(--ellmgate-error)]">{formError}</p>{/if}
      <div class="flex flex-wrap items-center justify-end gap-3">
        {#if policyId && canManage && !loading && !loadError}
          <button type="button" class="btn-ghost-destructive mr-auto flex items-center gap-2" disabled={saving || deleting} onclick={() => { confirmingDelete = true }}>
            <Trash2 class="h-4 w-4" /> Delete budget
          </button>
        {/if}
        {#if canManage}
          <button type="button" class="btn-secondary" disabled={saving} onclick={() => goto(LIST_HREF)}>Cancel</button>
          <button type="button" class="btn-primary" disabled={saving || loading || Boolean(loadError)} onclick={save}>
            {saving ? "Saving…" : policyId ? "Save changes" : "Add budget"}
          </button>
        {:else}
          <button type="button" class="btn-secondary" onclick={() => goto(LIST_HREF)}>Close</button>
        {/if}
      </div>
    </div>
  {/snippet}
</ConfigurationEditorPage>

{#if confirmingDelete}
  <ConfirmDialog
    open={true}
    title="Delete budget"
    message={`Delete the budget for ${scopeLabel}? This cannot be undone.`}
    confirmLabel="Delete"
    onconfirm={remove}
    oncancel={() => { confirmingDelete = false }}
  />
{/if}
