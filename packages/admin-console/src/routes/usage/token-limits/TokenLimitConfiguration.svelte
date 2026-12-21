<script lang="ts">
  import { onDestroy, onMount } from "svelte"
  import { beforeNavigate, goto } from "$app/navigation"
  import { page } from "$app/state"
  import { z } from "zod"
  import { Trash2 } from "@lucide/svelte"
  import ConfigurationEditorPage from "#lib/components/ConfigurationEditorPage.svelte"
  import ConfirmDialog from "#lib/components/ConfirmDialog.svelte"
  import { consoleFetch, readConsoleData } from "#lib/console-fetch.ts"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { clearBreadcrumbLabel, setBreadcrumbLabel } from "#lib/stores/breadcrumb-label.svelte.ts"
  import { USAGE_LIMITS_READ_ONLY } from "#lib/components/usage/usage-copy.ts"
  import { DepartmentRowSchema, RoleRowSchema, TokenLimitRowSchema, type DepartmentRow, type RoleRow, type TokenLimitRow } from "#lib/components/usage/usage-types.ts"
  import {
    buildTokenLimitPayload,
    emptyTokenLimitForm,
    readApiError,
    tokenLimitFormFromRecord,
    tokenLimitStatus,
    type TokenLimitFormValues,
  } from "#lib/token-limit-form.ts"

  const LIST_HREF = "/usage?tab=limits"
  const SECTIONS = [
    { id: "details", label: "Name & target" },
    { id: "caps", label: "Caps" },
    { id: "schedule", label: "Schedule" },
  ]
  const hint = "mt-1 text-xs text-[var(--ellmgate-text-secondary)]"
  const label = "mb-1 block text-sm font-medium text-[var(--ellmgate-text)]"

  let { limitId = null }: { limitId?: string | null } = $props()

  let loading = $state(true)
  let loadError = $state("")
  let saving = $state(false)
  let deleting = $state(false)
  let confirmingDelete = $state(false)
  let formError = $state("")
  let form = $state<TokenLimitFormValues>(emptyTokenLimitForm())
  let saved = $state<TokenLimitRow | null>(null)
  const savedName = $derived(saved?.name ?? "")
  let baseline = $state("")
  let roles = $state<RoleRow[]>([])
  let departments = $state<DepartmentRow[]>([])

  const canManage = $derived(page.data.permissionFlags?.manage_usage === true)
  const snapshot = $derived(JSON.stringify(form))
  const dirty = $derived(!loading && !loadError && canManage && snapshot !== baseline)
  const status = $derived(saved ? tokenLimitStatus(saved) : null)
  const title = $derived(limitId ? savedName || "Token limit" : "Add token limit")
  const breadcrumbPath = page.url.pathname

  beforeNavigate((navigation) => {
    if (saving) {
      navigation.cancel()
      return
    }
    if (navigation.to?.url.pathname === page.url.pathname && !navigation.willUnload) return
    if (!dirty) return
    if (navigation.type === "leave" || !window.confirm("Discard unsaved changes to this limit?")) navigation.cancel()
  })

  async function optionalList<T>(url: string, schema: z.ZodType<T>): Promise<T[]> {
    try {
      return await readConsoleData(await consoleFetch(url), z.array(schema), "Request failed")
    } catch {
      return []
    }
  }

  async function load() {
    loading = true
    loadError = ""
    try {
      const [roleRows, departmentRows, record] = await Promise.all([
        optionalList("/api/v1/roles", RoleRowSchema),
        optionalList("/api/v1/departments", DepartmentRowSchema),
        limitId
          ? consoleFetch(`/api/v1/token-limits/${encodeURIComponent(limitId)}`).then((response) =>
              readConsoleData(response, TokenLimitRowSchema, "Token limit could not be loaded"),
            )
          : Promise.resolve(null),
      ])
      roles = roleRows
      departments = departmentRows
      form = record ? tokenLimitFormFromRecord(record) : emptyTokenLimitForm()
      saved = record
      setBreadcrumbLabel(breadcrumbPath, record?.name ?? "Add token limit")
      baseline = JSON.stringify(form)
    } catch {
      loadError = "This limit could not be loaded. Retry, or go back to the list."
    } finally {
      loading = false
    }
  }

  onMount(load)
  onDestroy(() => clearBreadcrumbLabel(breadcrumbPath))

  function update(patch: Partial<TokenLimitFormValues>) {
    form = { ...form, ...patch }
    formError = ""
  }

  async function save() {
    if (!canManage || saving) return
    const result = buildTokenLimitPayload(form)
    if (!result.ok) {
      formError = result.error
      return
    }
    saving = true
    formError = ""
    try {
      const response = await consoleFetch(limitId ? `/api/v1/token-limits/${encodeURIComponent(limitId)}` : "/api/v1/token-limits", {
        method: limitId ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(result.payload),
      })
      if (!response.ok) {
        formError = await readApiError(response, limitId ? "Failed to update limit." : "Failed to create limit.")
        return
      }
      addToast(limitId ? "Limit updated." : "Limit created.")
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
    if (!limitId || deleting) return
    deleting = true
    try {
      const response = await consoleFetch(`/api/v1/token-limits/${encodeURIComponent(limitId)}`, { method: "DELETE" })
      if (!response.ok) {
        addToast("Failed to delete limit.", "error")
        return
      }
      addToast("Limit deleted.")
      baseline = snapshot
      await goto(LIST_HREF)
    } catch {
      addToast("Failed to delete limit.", "error")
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
  sections={loading || loadError ? [] : SECTIONS}
  description={canManage ? "Cap tokens or cost for everyone, a role or a department." : USAGE_LIMITS_READ_ONLY}
>
  {#snippet content(active: string)}
    {#if loading}
      <p role="status" class="px-6 py-5 text-sm text-[var(--ellmgate-text-secondary)]">Loading limit…</p>
    {:else if loadError}
      <div role="alert" class="space-y-4 px-6 py-5">
        <p class="text-sm">{loadError}</p>
        <button type="button" class="btn-secondary" onclick={load}>Retry</button>
      </div>
    {:else}
      <fieldset disabled={!canManage || saving || deleting} class="min-w-0 px-6 py-5">
        <div class="space-y-5" data-section="details" hidden={active !== "details"}>
          {#if status}
            <p class="flex items-center gap-2 text-sm text-[var(--ellmgate-text-secondary)]">Status <span class="badge {status === 'Active' ? 'badge-green' : status === 'Scheduled' ? 'badge-blue' : 'badge-gray'}">{status}</span></p>
          {/if}
          <div class="max-w-md">
            <label for="limit-name" class={label}>Name</label>
            <input id="limit-name" type="text" maxlength="255" required class="input-field w-full" placeholder="Monthly global cap" value={form.name} oninput={(event) => update({ name: event.currentTarget.value })} />
            <p class={hint}>Unique. Shown to people when the limit stops them.</p>
          </div>
          <div class="max-w-md">
            <label for="limit-target" class={label}>Applies to</label>
            <select id="limit-target" class="select-field" value={form.target} onchange={(event) => update({ target: event.currentTarget.value === "role" ? "role" : event.currentTarget.value === "department" ? "department" : "global" })}>
              <option value="global">Global</option>
              <option value="role">A role</option>
              <option value="department">A department</option>
            </select>
            <p class={hint}>
              {form.target === "department" ? "The department and those below it share one total." : "Each person is measured on their own usage."}
            </p>
          </div>
          {#if form.target === "role"}
            <div class="max-w-md">
              <label for="limit-role" class={label}>Role</label>
              <select id="limit-role" class="select-field" value={form.roleId} onchange={(event) => update({ roleId: event.currentTarget.value })}>
                <option value="">Select a role</option>
                {#each roles as role (role.id)}<option value={role.id}>{role.name}</option>{/each}
                {#if form.roleId && !roles.some((role) => role.id === form.roleId)}<option value={form.roleId}>{form.roleId}</option>{/if}
              </select>
            </div>
          {:else if form.target === "department"}
            <div class="max-w-md">
              <label for="limit-department" class={label}>Department</label>
              <select id="limit-department" class="select-field" value={form.departmentId} onchange={(event) => update({ departmentId: event.currentTarget.value })}>
                <option value="">Select a department</option>
                {#each departments as department (department.id)}<option value={department.id}>{department.name} ({department.code})</option>{/each}
                {#if form.departmentId && !departments.some((department) => department.id === form.departmentId)}<option value={form.departmentId}>{form.departmentId}</option>{/if}
              </select>
            </div>
          {/if}
        </div>

        <div class="space-y-5" data-section="caps" hidden={active !== "caps"}>
          <div class="grid max-w-2xl grid-cols-1 gap-5 md:grid-cols-2">
            <div>
              <label for="limit-period" class={label}>Period</label>
              <select id="limit-period" class="select-field" value={form.period} onchange={(event) => update({ period: event.currentTarget.value === "daily" ? "daily" : "monthly" })}>
                <option value="daily">Daily</option>
                <option value="monthly">Monthly</option>
              </select>
              <p class={hint}>Resets at midnight UTC.</p>
            </div>
            <div>
              <label for="limit-type" class={label}>Cap on</label>
              <select id="limit-type" class="select-field" value={form.limitType} onchange={(event) => update({ limitType: event.currentTarget.value === "cost" ? "cost" : event.currentTarget.value === "both" ? "both" : "tokens" })}>
                <option value="tokens">Tokens</option>
                <option value="cost">Cost</option>
                <option value="both">Tokens and cost</option>
              </select>
              <p class={hint}>With both, whichever is reached first applies.</p>
            </div>
            {#if form.limitType === "tokens" || form.limitType === "both"}
              <div>
                <label for="limit-max-tokens" class={label}>Max tokens</label>
                <input id="limit-max-tokens" type="text" inputmode="numeric" class="input-field w-full font-mono" placeholder="1000000" value={form.maxTokens} oninput={(event) => update({ maxTokens: event.currentTarget.value })} />
                <p class={hint}>Input, output and cache write tokens.</p>
              </div>
            {/if}
            {#if form.limitType === "cost" || form.limitType === "both"}
              <div>
                <label for="limit-max-cost" class={label}>Max cost (USD)</label>
                <input id="limit-max-cost" type="text" inputmode="decimal" class="input-field w-full font-mono" placeholder="50.00" value={form.maxCostUsd} oninput={(event) => update({ maxCostUsd: event.currentTarget.value })} />
                <p class={hint}>Known cost only; unpriced requests do not count.</p>
              </div>
            {/if}
          </div>
        </div>

        <div class="space-y-5" data-section="schedule" hidden={active !== "schedule"}>
          <div class="grid max-w-2xl grid-cols-1 gap-5 md:grid-cols-2">
            <div>
              <label for="limit-start-date" class={label}>Start (UTC)</label>
              <input id="limit-start-date" type="datetime-local" class="input-field w-full" value={form.startsAt} oninput={(event) => update({ startsAt: event.currentTarget.value })} />
            </div>
            <div>
              <label for="limit-end-date" class={label}>End (UTC)</label>
              <input id="limit-end-date" type="datetime-local" class="input-field w-full" value={form.endsAt} oninput={(event) => update({ endsAt: event.currentTarget.value })} />
              <p class={hint}>Optional. Clear it for no end.</p>
            </div>
          </div>
          <label class="flex items-start gap-3 text-sm">
            <input id="limit-enabled" type="checkbox" class="mt-0.5 rounded" checked={form.enabled} onchange={(event) => update({ enabled: event.currentTarget.checked })} />
            <span>
              <span class="font-medium text-[var(--ellmgate-text)]">Enabled</span>
              <span class="block text-xs text-[var(--ellmgate-text-secondary)]">Disabled limits are kept but not enforced.</span>
            </span>
          </label>
        </div>
      </fieldset>
    {/if}
  {/snippet}
  {#snippet footer()}
    <div class="flex flex-col gap-2 px-6 py-4">
      {#if formError}<p role="alert" class="text-sm text-[var(--ellmgate-error)]">{formError}</p>{/if}
      <div class="flex flex-wrap items-center justify-end gap-3">
        {#if limitId && canManage && !loading && !loadError}
          <button type="button" class="btn-ghost-destructive mr-auto flex items-center gap-2" disabled={saving || deleting} onclick={() => { confirmingDelete = true }}>
            <Trash2 class="h-4 w-4" /> Delete limit
          </button>
        {/if}
        {#if canManage}
          <button type="button" class="btn-secondary" disabled={saving} onclick={() => goto(LIST_HREF)}>Cancel</button>
          <button type="button" class="btn-primary" disabled={saving || loading || Boolean(loadError)} onclick={save}>
            {saving ? "Saving…" : limitId ? "Save changes" : "Add limit"}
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
    title="Delete limit"
    message={`Delete the token limit "${savedName}"? This cannot be undone.`}
    confirmLabel="Delete"
    onconfirm={remove}
    oncancel={() => { confirmingDelete = false }}
  />
{/if}
