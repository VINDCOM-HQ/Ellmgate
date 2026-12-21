<script lang="ts">
  import { onMount } from "svelte"
  import { beforeNavigate, goto } from "$app/navigation"
  import { page } from "$app/state"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { departmentPayload } from "#lib/department-form.ts"
  interface Department {
    id: string
    name: string
    code: string
    costCentre: string
    glAccount?: string | null
    parentDepartmentId?: string | null
    status: string
    path: string
  }

  let departments = $state<Department[]>([])
  let loading = $state(true)
  let editingId = $state<string | null>(null)
  let form = $state({
    name: "",
    code: "",
    costCentre: "",
    glAccount: "",
    parentDepartmentId: "",
  })

  let { resourceId = null }: { resourceId?: string | null } = $props()
  let saving = $state(false)
  let formError = $state("")
  let loadError = $state("")
  let baseline = $state("")
  const snapshot = $derived(JSON.stringify(form))
  const dirty = $derived(!loading && !loadError && snapshot !== baseline)
  const activeDepartments = $derived(departments.filter((department) => department.status === "active" || department.id === form.parentDepartmentId))
  beforeNavigate((navigation) => {
    if (navigation.to?.url.pathname === page.url.pathname && !navigation.willUnload) return
    if (!dirty) return
    if (navigation.type === "leave" || !window.confirm("Discard unsaved department settings?")) navigation.cancel()
  })
  async function loadEditor() {
    loading = true
    loadError = ""
    try {
      const response = await consoleFetch("/api/v1/departments?includeArchived=true")
      if (!response.ok) throw new Error("load")
      departments = (await response.json()).data ?? []
      if (resourceId) {
        const department = departments.find((entry) => entry.id === resourceId)
        if (!department) throw new Error("missing")
        editingId = department.id
        form = { name: department.name, code: department.code, costCentre: department.costCentre, glAccount: department.glAccount ?? "", parentDepartmentId: department.parentDepartmentId ?? "" }
      }
      baseline = snapshot
    } catch {
      loadError = "Department settings could not be loaded. Retry before making changes."
    } finally {
      loading = false
    }
  }
  onMount(loadEditor)
  async function saveDepartment() {
    if (saving) return
    saving = true
    formError = ""
    try {
      const response = await consoleFetch(editingId ? `/api/v1/departments/${editingId}` : "/api/v1/departments", {
        method: editingId ? "PATCH" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(departmentPayload(form, editingId ? "edit" : "create")),
      })
      if (!response.ok) {
        formError = errorMessageOf(await response.json().catch(() => null), "Save failed.")
        return
      }
      addToast(editingId ? "Department updated." : "Department created.")
      baseline = snapshot
      await goto("/departments")
    } catch {
      formError = "Department could not be saved. Your changes have been kept."
    } finally {
      saving = false
    }
  }
</script>
<svelte:head><title>{resourceId ? "Edit department" : "Create department"} - {page.data.branding?.appName ?? "Admin Console"}</title></svelte:head>
<div class="mx-auto w-full max-w-4xl space-y-8 pb-6">
  <header class="space-y-3"><a href="/departments" class="text-sm underline underline-offset-4">Back</a><h1 class="text-2xl font-semibold">{resourceId ? "Edit department" : "Create department"}</h1><p class="text-sm text-[var(--muted-foreground)]">Configure department identity, chargeback details and hierarchy.</p>{#if dirty}<p role="status" class="text-sm text-[var(--muted-foreground)]">Unsaved changes</p>{/if}</header>
  {#if loading}<p role="status">Loading department settings…</p>
  {:else if loadError}<div role="alert" class="card space-y-4 p-6"><p>{loadError}</p><button class="btn-secondary" onclick={loadEditor}>Retry</button></div>
  {:else}
  <form onsubmit={(event) => { event.preventDefault(); void saveDepartment() }}>
    <fieldset disabled={saving} class="min-w-0">
    <div class="space-y-6">
      <div>
        <label for="dept-name" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Name</label>
        <input id="dept-name" required class="input-field w-full" bind:value={form.name} />
      </div>
      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label for="dept-code" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Department Code</label>
          <input
            id="dept-code" required
            class="input-field w-full"
            bind:value={form.code}
            disabled={!!editingId}
            placeholder="e.g. ENG"
            aria-describedby="dept-code-hint"
          />
          <p id="dept-code-hint" class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">
            Required unique short ID for CSV imports and reports. Cannot be changed after create.
          </p>
        </div>
        <div>
          <label for="dept-cost-centre" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Cost Centre</label>
          <input id="dept-cost-centre" required class="input-field w-full" bind:value={form.costCentre} />
        </div>
      </div>
      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label for="dept-gl" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">GL Account</label>
          <input id="dept-gl" class="input-field w-full" bind:value={form.glAccount} />
        </div>
        <div>
          <label for="dept-parent" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Parent Department</label>
          <select id="dept-parent" class="select-field w-full" bind:value={form.parentDepartmentId}>
            <option value="">None (root)</option>
            {#each activeDepartments.filter((d) => d.id !== editingId) as parent}
              <option value={parent.id}>{parent.name} ({parent.code})</option>
            {/each}
          </select>
        </div>
      </div>
    </div>
    </fieldset>
    <div class="mt-6 flex flex-wrap items-center gap-3 border-t border-[var(--border)] pt-6">
      {#if formError}<p role="alert" class="w-full text-sm text-[var(--destructive)]">{formError}</p>{/if}
      <button type="submit" class="btn-primary" disabled={saving}>{saving ? "Saving…" : resourceId ? "Save changes" : "Create department"}</button><button type="button" class="btn-ghost" disabled={saving} onclick={() => goto("/departments")}>Cancel</button>
    </div>
  </form>
  {/if}
</div>
