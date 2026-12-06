<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import PageHeader from "#lib/components/PageHeader.svelte"
  import SearchInput from "#lib/components/SearchInput.svelte"
  import DataTable from "#lib/components/DataTable.svelte"
  import Badge from "#lib/components/Badge.svelte"
  import Sheet from "#lib/components/Sheet.svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { confirmDialog } from "#lib/dialogs.svelte.ts"
  import { Plus, Archive, Upload, CircleHelp, X, Filter, Building2 } from "@lucide/svelte"
  import EmptyState from "#lib/components/EmptyState.svelte"
  import {
    countActiveDepartmentFilters,
    defaultDepartmentListFilterState,
    filterAndSortDepartments,
    type DepartmentGlAccountFilter,
    type DepartmentSortFilter,
    type DepartmentStatusFilter,
  } from "#lib/department-management-filters.ts"
  import { departmentPayload } from "#lib/department-form.ts"
  import { importDepartmentAssignments } from "#lib/department-import.ts"
  import DepartmentIdpRulesCard from "#lib/components/departments/DepartmentIdpRulesCard.svelte"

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
  let sheetOpen = $state(false)
  let editingId = $state<string | null>(null)
  let importOpen = $state(false)
  let importCsv = $state("")
  let showHelp = $state(false)
  let searchQuery = $state("")
  let statusFilter = $state<DepartmentStatusFilter>("")
  let parentFilter = $state("")
  let glAccountFilter = $state<DepartmentGlAccountFilter>("")
  let sortBy = $state<DepartmentSortFilter>("name")
  let form = $state({
    name: "",
    code: "",
    costCentre: "",
    glAccount: "",
    parentDepartmentId: "",
  })

  async function loadDepartments() {
    loading = true
    try {
      const res = await consoleFetch("/api/v1/departments?includeArchived=true")
      if (res.ok) {
        const json = await res.json()
        departments = json.data ?? []
      } else {
        addToast("Failed to load departments.", "error")
      }
    } catch {
      addToast("Failed to load departments.", "error")
    } finally {
      loading = false
    }
  }

  onMount(loadDepartments)

  function resetForm() {
    form = { name: "", code: "", costCentre: "", glAccount: "", parentDepartmentId: "" }
    editingId = null
  }

  function openCreate() {
    resetForm()
    sheetOpen = true
  }

  function openEdit(department: Department) {
    editingId = department.id
    form = {
      name: department.name,
      code: department.code,
      costCentre: department.costCentre,
      glAccount: department.glAccount ?? "",
      parentDepartmentId: department.parentDepartmentId ?? "",
    }
    sheetOpen = true
  }

  async function saveDepartment() {
    const payload = departmentPayload(form, editingId ? "edit" : "create")

    const url = editingId ? `/api/v1/departments/${editingId}` : "/api/v1/departments"
    const method = editingId ? "PATCH" : "POST"
    const res = await consoleFetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    })

    if (res.ok) {
      addToast(editingId ? "Department updated." : "Department created.")
      sheetOpen = false
      resetForm()
      await loadDepartments()
    } else {
      const body = await res.json().catch(() => null)
      addToast(errorMessageOf(body, "Save failed."), "error")
    }
  }

  async function archiveDepartment(id: string) {
    if (!(await confirmDialog({ title: "Archive department", message: "Archive this department?", confirmLabel: "Archive", variant: "neutral" }))) return
    const res = await consoleFetch(`/api/v1/departments/${id}/archival`, { method: "POST" })
    if (res.ok) {
      addToast("Department archived.")
      await loadDepartments()
    } else {
      addToast("Archive failed.", "error")
    }
  }

  async function runImport() {
    const res = await importDepartmentAssignments(consoleFetch, importCsv)
    if (res.ok) {
      const json = await res.json()
      addToast(`Import complete: ${json.data?.assigned ?? 0} assigned, ${json.data?.skipped ?? 0} skipped.`)
      importOpen = false
      importCsv = ""
      await loadDepartments()
    } else {
      addToast("Import failed.", "error")
    }
  }

  const activeDepartments = $derived(departments.filter((d) => d.status === "active"))
  const canManageDepartments = $derived(page.data.permissionFlags?.manage_departments === true)

  const filteredDepartments = $derived(
    filterAndSortDepartments(departments, {
      searchQuery,
      statusFilter,
      parentFilter,
      glAccountFilter,
      sortBy,
    }),
  )

  const activeFilterCount = $derived(
    countActiveDepartmentFilters({
      searchQuery,
      statusFilter,
      parentFilter,
      glAccountFilter,
      sortBy,
    }),
  )

  function clearFilters(): void {
    const defaults = defaultDepartmentListFilterState()
    searchQuery = defaults.searchQuery
    statusFilter = defaults.statusFilter
    parentFilter = defaults.parentFilter
    glAccountFilter = defaults.glAccountFilter
    sortBy = defaults.sortBy
  }
</script>

<svelte:head>
  <title>Departments - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <PageHeader
    title="Departments"
    description="Organise users for usage attribution and chargeback reporting."
  >
    {#snippet actions()}
      <button class="icon-btn order-last" onclick={() => { showHelp = true }} aria-label="Help" title="How to manage departments">
        <CircleHelp class="h-4 w-4" />
      </button>
      {#if canManageDepartments}
        <button class="btn-ghost flex items-center gap-2" onclick={() => { importOpen = true }}>
          <Upload class="h-4 w-4" />
          Import CSV
        </button>
        <button class="btn-primary flex items-center gap-2 order-[900]" onclick={openCreate}>
          <Plus class="h-4 w-4" />
          Add Department
        </button>
      {/if}
    {/snippet}
  </PageHeader>

  {#if !loading}
    <div class="card p-4 space-y-4">
      <div class="flex flex-wrap items-center gap-3">
        <Filter class="h-4 w-4 text-slate-400 shrink-0" />
        <SearchInput
          bind:value={searchQuery}
          placeholder="Search by name, department code, cost centre, or GL account…"
          maxWidth="min-w-[240px] flex-1 max-w-md"
        />
        <select
          value={statusFilter}
          onchange={(e) => {
            statusFilter = e.currentTarget.value as DepartmentStatusFilter
          }}
          class="select-field text-sm py-1.5 w-auto min-w-[130px]"
          aria-label="Filter by status"
        >
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="archived">Archived</option>
        </select>
        <select
          value={parentFilter}
          onchange={(e) => {
            parentFilter = e.currentTarget.value
          }}
          class="select-field text-sm py-1.5 w-auto min-w-[170px]"
          aria-label="Filter by parent department"
        >
          <option value="">All parents</option>
          <option value="root">Root departments</option>
          {#each activeDepartments as parent}
            <option value={parent.id}>Child of {parent.name}</option>
          {/each}
        </select>
        <select
          value={glAccountFilter}
          onchange={(e) => {
            glAccountFilter = e.currentTarget.value as DepartmentGlAccountFilter
          }}
          class="select-field text-sm py-1.5 w-auto min-w-[150px]"
          aria-label="Filter by GL account"
        >
          <option value="">All GL accounts</option>
          <option value="with">Has GL account</option>
          <option value="without">No GL account</option>
        </select>
        <select
          value={sortBy}
          onchange={(e) => {
            sortBy = e.currentTarget.value as DepartmentSortFilter
          }}
          class="select-field text-sm py-1.5 w-auto min-w-[150px]"
          aria-label="Sort departments"
        >
          <option value="name">Name (A to Z)</option>
          <option value="code">Department Code</option>
          <option value="cost_centre">Cost centre</option>
          <option value="status">Status</option>
        </select>
      </div>
      <div class="flex flex-wrap items-center gap-4">
        {#if activeFilterCount > 0}
          <button type="button" class="btn-ghost" onclick={clearFilters}>
            Clear filters ({activeFilterCount})
          </button>
        {/if}
        {#if departments.length > 0}
          <span class="text-xs text-[var(--ellmgate-text-secondary)] ml-auto">
            {filteredDepartments.length} of {departments.length} department{departments.length === 1 ? "" : "s"}
            {#if activeFilterCount > 0}
              matching filters
            {/if}
          </span>
        {/if}
      </div>
    </div>
  {/if}

  <DataTable {loading} empty={departments.length === 0} emptyMessage="No departments configured." columns={6}>
    {#snippet header()}
      <tr>
        <th>Name</th>
        <th>Department Code</th>
        <th>Cost Centre</th>
        <th>GL Account</th>
        <th>Status</th>
        <th>Actions</th>
      </tr>
    {/snippet}

    {#each filteredDepartments as department}
      <tr onclick={() => { if (canManageDepartments) openEdit(department) }} class="{canManageDepartments ? 'cursor-pointer' : ''} transition-colors hover:bg-[color-mix(in_srgb,var(--ellmgate-primary)_6%,transparent)]">
        <td class="font-medium">{department.name}</td>
        <td class="font-mono text-xs">{department.code}</td>
        <td class="font-mono text-xs">{department.costCentre}</td>
        <td class="text-sm">{department.glAccount ?? "Not set"}</td>
        <td>
          <Badge variant={department.status === "active" ? "green" : "gray"}>
            {department.status}
          </Badge>
        </td>
        <td>
          <div class="flex gap-2">
            {#if canManageDepartments && department.status === "active"}
              <button class="btn-ghost-destructive" onclick={(e) => { e.stopPropagation(); archiveDepartment(department.id) }}>
                <Archive class="h-3 w-3" />
                Archive
              </button>
            {/if}
          </div>
        </td>
      </tr>
    {/each}
    {#if !loading && departments.length > 0 && filteredDepartments.length === 0}
      <EmptyState icon={Building2} colspan={6} title="No departments match" message="No departments match the current filters. Adjust or clear the filters to continue." />
    {/if}
  </DataTable>

  {#if !loading}
    <DepartmentIdpRulesCard
      {departments}
      canManage={canManageDepartments}
      access={page.data.licenseFeatureAccess?.oidcSso}
    />
  {/if}
</div>

<Sheet bind:open={sheetOpen} title={editingId ? "Edit Department" : "Add Department"} width="lg">
  {#snippet content()}
    <div class="px-6 py-5 space-y-4">
      <div>
        <label for="dept-name" class="block text-xs font-medium text-slate-500 mb-1">Name</label>
        <input id="dept-name" class="input-field w-full" bind:value={form.name} />
      </div>
      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label for="dept-code" class="block text-xs font-medium text-slate-500 mb-1">Department Code</label>
          <input
            id="dept-code"
            class="input-field w-full"
            bind:value={form.code}
            disabled={!!editingId}
            placeholder="e.g. ENG"
            aria-describedby="dept-code-hint"
          />
          <p id="dept-code-hint" class="mt-1 text-xs text-slate-400">
            Required unique short ID for CSV imports and reports. Cannot be changed after create.
          </p>
        </div>
        <div>
          <label for="dept-cost-centre" class="block text-xs font-medium text-slate-500 mb-1">Cost Centre</label>
          <input id="dept-cost-centre" class="input-field w-full" bind:value={form.costCentre} />
        </div>
      </div>
      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label for="dept-gl" class="block text-xs font-medium text-slate-500 mb-1">GL Account</label>
          <input id="dept-gl" class="input-field w-full" bind:value={form.glAccount} />
        </div>
        <div>
          <label for="dept-parent" class="block text-xs font-medium text-slate-500 mb-1">Parent Department</label>
          <select id="dept-parent" class="select-field w-full" bind:value={form.parentDepartmentId}>
            <option value="">None (root)</option>
            {#each activeDepartments.filter((d) => d.id !== editingId) as parent}
              <option value={parent.id}>{parent.name} ({parent.code})</option>
            {/each}
          </select>
        </div>
      </div>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="flex gap-3 px-6 py-4">
      <button class="btn-primary" onclick={saveDepartment}>Save</button>
      <button class="btn-ghost" onclick={() => { sheetOpen = false; resetForm() }}>Cancel</button>
    </div>
  {/snippet}
</Sheet>

<Sheet bind:open={importOpen} title="Import Department Assignments" width="lg">
  {#snippet content()}
    <div class="px-6 py-5 space-y-3">
      <p class="text-sm text-slate-500">CSV columns: email, department_code, effective_from (optional)</p>
      <textarea class="input-field w-full min-h-48 font-mono text-xs" bind:value={importCsv} placeholder="email,department_code,effective_from"></textarea>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="flex gap-3 px-6 py-4">
      <button class="btn-primary" onclick={runImport}>Import</button>
      <button class="btn-ghost" onclick={() => { importOpen = false }}>Cancel</button>
    </div>
  {/snippet}
</Sheet>

<Sheet bind:open={showHelp} title="Managing Departments" width="2xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-6 text-sm text-[var(--ellmgate-text)]">
      <p>
        Departments group users for token usage attribution, chargeback reporting, and department-scoped token limits. Each user can have one primary department at a time.
      </p>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Filtering &amp; sorting</h3>
        <ul class="space-y-1.5 list-disc list-inside text-[var(--ellmgate-text-secondary)]">
          <li>
            <strong class="text-[var(--ellmgate-text-secondary)]">Search</strong>: matches name, department code, cost centre, or GL account.
          </li>
          <li>
            <strong class="text-[var(--ellmgate-text-secondary)]">Status</strong>: active or archived departments.
          </li>
          <li>
            <strong class="text-[var(--ellmgate-text-secondary)]">Parent</strong>: root departments or children of a selected parent.
          </li>
          <li>
            <strong class="text-[var(--ellmgate-text-secondary)]">GL account</strong>: departments with or without a configured GL account.
          </li>
          <li>
            <strong class="text-[var(--ellmgate-text-secondary)]">Sort</strong>: name, department code, cost centre, or status.
          </li>
        </ul>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Column Reference</h3>
        <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
          <table class="w-full text-left text-sm">
            <thead class="bg-[var(--ellmgate-background)]">
              <tr>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)] w-[120px]">Column</th>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Description</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-[var(--ellmgate-border)]">
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Name</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Human-readable department name shown in reports and the user detail panel.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Department Code</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Unique identifier (letters, numbers, hyphens, underscores). Immutable after creation. Used in CSV imports.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Cost Centre</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Finance cost centre code for chargeback and usage roll-up reporting.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">GL Account</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Optional general ledger account for financial reconciliation.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Status</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Active departments can receive user assignments. Archived departments are hidden from new assignments.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Field Reference</h3>
        <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
          <table class="w-full text-left text-sm">
            <thead class="bg-[var(--ellmgate-background)]">
              <tr>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)] w-[140px]">Field</th>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Description</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-[var(--ellmgate-border)]">
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Name</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Display name for the department (e.g. Engineering, Platform Security).</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Department Code</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">
                  Short unique ID used in CSV imports and reports. Required and cannot be changed after create.
                  <span class="inline-block mt-1"><code class="text-xs bg-slate-100 dark:bg-slate-700 px-1.5 py-0.5 rounded font-mono">ENG</code> <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1.5 py-0.5 rounded font-mono">platform-sec</code></span>
                </td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Cost Centre</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Finance cost centre for usage chargeback (e.g. <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">CC-1001</code>).</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">GL Account</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Optional ledger account for finance exports and reconciliation.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Parent Department</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Optional hierarchy link set in the Add/Edit form only (not shown as a table column). Child departments inherit subtree scoping for department-level usage views and limits.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Assigning Users to Departments</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-2 text-[var(--ellmgate-text-secondary)]">
          <p>There are two ways to assign a user&rsquo;s primary department from the admin console:</p>
          <ul class="space-y-1.5 list-disc list-inside">
            <li><strong class="text-[var(--ellmgate-text)]">Manual</strong>: assign on the <a href="/users" class="text-blue-600 dark:text-blue-400 hover:underline">Users</a> page detail panel</li>
            <li><strong class="text-[var(--ellmgate-text)]">CSV import</strong>: bulk-assign users by email and department code (see below)</li>
          </ul>
          <p class="text-xs text-slate-400 pt-2 border-t border-[var(--ellmgate-border)]">
            <strong class="text-[var(--ellmgate-text)]">IdP group rules</strong>, on the card below the department table, assign a department automatically when a person signs in through the identity provider. The enabled rule with the lowest priority number that matches one of their groups wins. Switch a rule off to pause it, change its priority to reorder it, or delete it. Deleting a rule does not change departments already assigned. Adding, changing or deleting a rule needs the Enterprise identity provider licence; without it the rules stay visible, read only.
            Only one primary department is active per user at a time. Assignments can have effective dates for historical tracking.
          </p>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">CSV Import Format</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-3">
          <p class="text-[var(--ellmgate-text-secondary)]"><strong class="text-[var(--ellmgate-text)]">Import CSV</strong> bulk-assigns <em>users</em> to existing departments. It does not create or update department records. Required columns:</p>
          <pre class="text-xs font-mono text-[var(--ellmgate-text)] bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))] rounded p-3">email,department_code,effective_from
jane@example.com,ENG,2026-01-01
john@example.com,PLATFORM</pre>
          <ul class="space-y-1 text-xs text-slate-400">
            <li><code class="bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">email</code> must match an existing SSO-provisioned user</li>
            <li><code class="bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">department_code</code> must match an active department code</li>
            <li><code class="bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">effective_from</code> is optional (ISO date); defaults to today</li>
          </ul>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Archiving Departments</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-2 text-[var(--ellmgate-text-secondary)]">
          <p>Use the <strong class="text-[var(--ellmgate-text)]">Archive</strong> action on active department rows to mark a department as archived. Archived departments remain in the table (filter by status) for historical reporting but cannot receive new user assignments.</p>
          <p class="text-xs text-slate-400 pt-2 border-t border-[var(--ellmgate-border)]">
            Existing users assigned to an archived department retain their assignment until reassigned manually or via import.
          </p>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Usage and Limits</h3>
        <p class="text-[var(--ellmgate-text-secondary)]">
          Token usage is attributed to a user&rsquo;s primary department for chargeback reports. Department-scoped token limits can be configured on the Usage &amp; Limits page. Parent departments can roll up usage from their subtree.
        </p>
      </div>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="px-6 py-4 flex justify-end"><button class="btn-primary" onclick={() => { showHelp = false }}>Got it</button></div>
  {/snippet}
</Sheet>
