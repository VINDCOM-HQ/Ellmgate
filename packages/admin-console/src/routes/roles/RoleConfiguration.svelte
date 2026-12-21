<script lang="ts">
  import { allPages } from "#lib/console-pages.ts"
  import { consoleFetch, readConsoleData } from "#lib/console-fetch.ts"
  import { z } from "zod"
  import { onDestroy, onMount } from "svelte"
  import { beforeNavigate, goto } from "$app/navigation"
  import { page } from "$app/state"
  import Badge from "#lib/components/Badge.svelte"
  import RoleApplicabilityPicker from "#lib/components/roles/RoleApplicabilityPicker.svelte"
  import RolePermissionChecklist from "#lib/components/roles/RolePermissionChecklist.svelte"
  import { builtInRoleDescription } from "#lib/built-in-roles.ts"
  import RoleEffortPolicyFields from "#lib/components/roles/RoleEffortPolicyFields.svelte"
  import RoleDepartmentScopeField from "#lib/components/roles/RoleDepartmentScopeField.svelte"
  import RoleAppliedRules from "#lib/components/roles/RoleAppliedRules.svelte"
  import RoleOverviewPanel from "#lib/components/roles/RoleOverviewPanel.svelte"
  import ConfirmDialog from "#lib/components/ConfirmDialog.svelte"
  import { clearBreadcrumbLabel, setBreadcrumbLabel } from "#lib/stores/breadcrumb-label.svelte.ts"
  import { RoleHolderSourceSchema, roleOverview, withHolderDetail, type RoleHolderSource } from "#lib/roles-overview.ts"
  import { Trash2 } from "@lucide/svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { notifyGettingStartedChanged } from "#lib/getting-started/events.ts"
  import { RoleActions } from "#lib/role-actions.ts"
  import { identityProviderGroupsAccess } from "#lib/identity-provider-groups.ts"
  import {
    applicabilityChoices,
    appliesToSummary,
    emptyRoleForm,
    formToPayload,
    friendlyRoleError,
    roleFormIssue,
    roleRefusalMessage,
    roleToForm,
    roleUsesDepartmentScope,
    withFlag,
    RoleRecordSchema,
    type RoleFormState,
    type RoleRecord,
  } from "#lib/role-form.ts"
  import {
    assignableUsers,
    DirectoryUserSchema,
    ModelSummarySchema,
    PolicySummarySchema,
    reconcileAssignees,
    RoleAssigneeSchema,
    RoleAssignmentSummarySchema,
    ScopeDepartmentSchema,
    type DirectoryUser,
    type ScopeDepartment,
    type ModelSummary,
    type PolicySummary,
  } from "#lib/role-form-lookups.ts"

  let loading = $state(true)
  let saving = $state(false)
  let editingRole: RoleRecord | null = $state(null)
  let form: RoleFormState = $state(emptyRoleForm())
  let formError: string | null = $state(null)
  let droppedAssigneeCount = $state(0)
  let assigneesLoading = $state(false)

  let users: DirectoryUser[] = $state([])
  let holderSource: RoleHolderSource[] | null = $state(null)
  let confirmingDelete = $state(false)
  let deleting = $state(false)
  let usersLoading = $state(true)
  let usersFailed = $state(false)
  let usersReady: Promise<void> = Promise.resolve()
  let policies: PolicySummary[] = $state([])
  let models: ModelSummary[] = $state([])
  let rulesLoading = $state(true)
  let rulesFailed = $state(false)
  let departments: ScopeDepartment[] = $state([])
  let departmentsLoading = $state(true)
  let departmentsFailed = $state(false)

  const groupsAccess = $derived(identityProviderGroupsAccess(page.data))
  const viewerFlags = $derived<RoleActions.Flags>(page.data.permissionFlags ?? {})
  const sheetAccess = $derived(RoleActions.sheetAccess(viewerFlags, editingRole))
  const choices = $derived(applicabilityChoices(groupsAccess, editingRole))
  const overview = $derived(editingRole ? roleOverview(editingRole, holderSource, groupsAccess) : null)
  function deletable(role: RoleRecord | null, flags: RoleActions.Flags): boolean {
    return role !== null && !role.isSystem && RoleActions.canDelete(flags, role)
  }
  const canDeleteRole = $derived(deletable(editingRole, viewerFlags))

  async function fetchData<T>(url: string, schema: z.ZodType<T>): Promise<T[]> {
    return readConsoleData(await allPages(url), z.array(schema), "Request failed")
  }

  async function loadUsers() {
    try {
      const raw = await fetchData("/api/v1/users", z.unknown())
      users = assignableUsers(z.array(DirectoryUserSchema).parse(raw))
      holderSource = withHolderDetail(z.array(RoleHolderSourceSchema).safeParse(raw).data ?? null)
    } catch {
      usersFailed = true
      addToast("Failed to load the user directory.", "error")
    } finally {
      usersLoading = false
    }
  }

  async function loadRules() {
    try {
      const [policyRows, modelRows] = await Promise.all([
        fetchData("/api/v1/policies", PolicySummarySchema),
        fetchData("/api/v1/models", ModelSummarySchema),
      ])
      policies = policyRows
      models = modelRows
    } catch {
      rulesFailed = true
    } finally {
      rulesLoading = false
    }
  }

  async function loadDepartments() {
    try {
      departments = await fetchData("/api/v1/departments", ScopeDepartmentSchema)
    } catch {
      departmentsFailed = true
    } finally {
      departmentsLoading = false
    }
  }

  let { resourceId = null }: { resourceId?: string | null } = $props()
  let loadError = $state("")
  let baseline = $state("")
  const snapshot = $derived(JSON.stringify(form))
  const dirty = $derived(!loading && !loadError && snapshot !== baseline)
  beforeNavigate((navigation) => {
    if (navigation.to?.url.pathname === page.url.pathname && !navigation.willUnload) return
    if (!dirty) return
    if (navigation.type === "leave" || !window.confirm("Discard unsaved role settings?")) navigation.cancel()
  })
  async function loadEditor() {
    loading = true
    loadError = ""
    usersFailed = false
    try {
      usersReady = loadUsers()
      await Promise.all([usersReady, loadDepartments(), loadRules()])
      if (resourceId) {
        editingRole = await readConsoleData(await consoleFetch(`/api/v1/roles/${encodeURIComponent(resourceId)}`), RoleRecordSchema, "Role could not be loaded")
        form = roleToForm(editingRole, [], groupsAccess)
        setBreadcrumbLabel(page.url.pathname, editingRole.name)
        section = "overview"
        await loadAssignees(editingRole)
      }
      baseline = snapshot
    } catch {
      loadError = "Role settings could not be loaded. Retry before making changes."
    } finally {
      loading = false
    }
  }
  onMount(loadEditor)
  const breadcrumbPath = page.url.pathname
  onDestroy(() => clearBreadcrumbLabel(breadcrumbPath))
  let section = $state("membership")
  const sections = $derived([
    ...(resourceId ? [{ id: "overview", label: "Overview" }] : []),
    { id: "membership", label: "Role & membership" },
    { id: "permissions", label: "Permissions & scope" },
    { id: "effort", label: "Effort policy" },
    { id: "rules", label: "Applied rules" },
  ])

  async function handleDelete() {
    if (!editingRole || deleting) return
    deleting = true
    try {
      const response = await consoleFetch(`/api/v1/roles/${encodeURIComponent(editingRole.id)}`, { method: "DELETE" })
      if (!response.ok) {
        addToast(await roleRefusalMessage(response), "error")
        return
      }
      addToast("Role deleted.")
      notifyGettingStartedChanged({ source: "task" })
      baseline = snapshot
      await goto("/roles")
    } catch {
      addToast("Failed to delete role.", "error")
    } finally {
      deleting = false
      confirmingDelete = false
    }
  }

  async function loadAssignees(role: RoleRecord) {
    assigneesLoading = true
    try {
      const [assignees, summary] = await Promise.all([
        fetchData(`/api/v1/roles/${role.id}/assignments`, RoleAssigneeSchema),
        consoleFetch(`/api/v1/roles/${role.id}/assignment-summary`).then((response) =>
          readConsoleData(response, RoleAssignmentSummarySchema, "Request failed"),
        ),
      ])
      await usersReady
      if (editingRole?.id !== role.id) return
      const reconciled = usersFailed
        ? { userIds: assignees.map((user) => user.id), droppedCount: 0 }
        : reconcileAssignees(assignees, users, summary.unmatchedSubjectCount + summary.hiddenUserCount)
      form = { ...form, assignedUserIds: reconciled.userIds }
      droppedAssigneeCount = role.applicability === "explicit_subjects" ? reconciled.droppedCount : 0
    } catch {
      throw new Error("Role assignments could not be loaded")
    } finally {
      assigneesLoading = false
    }
  }

  async function handleSave() {
    if (!sheetAccess.canSave || saving || loading || usersFailed || assigneesLoading) return
    const issue = roleFormIssue(form)
    if (issue) {
      formError = issue
      return
    }
    saving = true
    formError = null
    try {
      const response = await consoleFetch(editingRole ? `/api/v1/roles/${editingRole.id}` : "/api/v1/roles", {
        method: editingRole ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(formToPayload(form)),
      })
      if (!response.ok) {
        formError = await roleRefusalMessage(response)
        return
      }
      addToast(editingRole ? "Role updated." : "Role created.")
      notifyGettingStartedChanged({ source: "task" })
      baseline = snapshot
      await goto("/roles")
    } catch {
      formError = friendlyRoleError(undefined)
    } finally {
      saving = false
    }
  }

</script>
<svelte:head><title>{editingRole?.name ?? (resourceId ? "Role" : "Create role")} - {page.data.branding?.appName ?? "Admin Console"}</title></svelte:head>
<div class="w-full space-y-6 pb-6">
  <header class="flex flex-wrap items-start justify-between gap-4">
    <div class="min-w-0 space-y-1.5">
      <div class="flex flex-wrap items-center gap-2">
        <h1 class="text-2xl font-semibold text-[var(--ellmgate-text)]">{editingRole?.name ?? (resourceId ? "Role" : "Create role")}</h1>
        {#if overview}
          <span class="badge {overview.role.isSystem ? 'badge-cyan' : 'badge-gray'}">{overview.role.isSystem ? "Built in" : "Custom"}</span>
          <span class="badge {overview.access === 'admin' ? 'badge-blue' : 'badge-gray'}">{overview.access === "admin" ? "Console access" : "Apps only"}</span>
        {/if}
      </div>
      <p class="max-w-3xl text-sm text-[var(--ellmgate-text-secondary)]">
        {overview?.description ?? (resourceId ? "Who holds this role, what it allows and its agent effort limits." : "Choose who holds the role, what it allows and its agent effort limits.")}
      </p>
    </div>
    {#if dirty}<span role="status" class="badge badge-amber">Unsaved changes</span>{/if}
  </header>
  {#if loading}<p role="status">Loading role settings…</p>
  {:else if loadError}<div role="alert" class="card space-y-4 p-6"><p>{loadError}</p><button class="btn-secondary" onclick={loadEditor}>Retry</button></div>
  {:else}
  <div class="grid items-start gap-8 lg:grid-cols-[13rem_minmax(0,1fr)] animate-fade-in">
    <nav aria-label="Role sections" class="section-nav">
      {#each sections as item (item.id)}<button type="button" class="section-nav-item" aria-current={section === item.id ? "page" : undefined} onclick={() => { section = item.id }}>{item.label}</button>{/each}
    </nav>
    <fieldset disabled={saving} class="min-w-0 space-y-6"><h2 class="text-lg font-semibold text-[var(--ellmgate-text)]">{sections.find((item) => item.id === section)?.label}</h2>
    {#if overview}
      <div hidden={section !== "overview"}>
        <RoleOverviewPanel {overview} onEditMembership={sheetAccess.membership ? () => { section = "membership" } : undefined} />
      </div>
    {/if}
    <div class="space-y-6" hidden={section !== "membership"}>
      <div>
        <div class="flex items-center gap-2 mb-1">
          <label for="role-name" class="block text-sm font-medium text-[var(--ellmgate-text)]">Role name</label>
          {#if editingRole?.isSystem}
            <Badge variant="purple">System</Badge>
          {/if}
        </div>
        <input
          id="role-name"
          type="text"
          value={form.name}
          maxlength="255"
          placeholder="e.g. Reviewers, Finance analysts"
          class="input-field max-w-md"
          disabled={editingRole?.isSystem === true || !sheetAccess.canSave}
          oninput={(e) => { form = { ...form, name: e.currentTarget.value } }}
        />
        {#if editingRole?.isSystem}
          <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">
            {builtInRoleDescription(editingRole) ?? ""} Built-in roles keep their name and permissions; you can change who holds them.
          </p>
        {/if}
      </div>

      {#if sheetAccess.notice}
        <p class="text-xs text-[var(--ellmgate-text-secondary)]" role="status">{sheetAccess.notice}</p>
      {/if}

      {#if !sheetAccess.membership && editingRole}
        <div>
          <p class="text-sm font-medium text-[var(--ellmgate-text)] mb-1">Who this role applies to</p>
          <p class="text-sm text-[var(--ellmgate-text-secondary)]">{appliesToSummary(editingRole, groupsAccess)}</p>
        </div>
      {:else}
        <RoleApplicabilityPicker
          applicability={form.applicability}
          {choices}
          {users}
          usersLoading={usersLoading || assigneesLoading}
          assignedUserIds={form.assignedUserIds}
          groupIds={form.groupIds}
          {groupsAccess}
          {droppedAssigneeCount}
          onApplicabilityChange={(value) => { form = { ...form, applicability: value } }}
          onUsersChange={(ids) => { form = { ...form, assignedUserIds: ids } }}
          onGroupsChange={(ids) => { form = { ...form, groupIds: ids } }}
        />
      {/if}

    </div>
    <div class="space-y-6" hidden={section !== "permissions"}>
      <RolePermissionChecklist
        flags={form.flags}
        readOnly={!sheetAccess.permissions}
        onToggle={(key, enabled) => { form = withFlag(form, key, enabled) }}
      />

      {#if roleUsesDepartmentScope(form.flags)}
        <RoleDepartmentScopeField
          departmentScopeId={form.departmentScopeId}
          readOnly={!sheetAccess.permissions}
          {departments}
          loading={departmentsLoading}
          failed={departmentsFailed}
          onchange={(departmentScopeId) => { form = { ...form, departmentScopeId } }}
        />
      {/if}

    </div>
    <div class="space-y-6" hidden={section !== "effort"}>
      <RoleEffortPolicyFields effort={form.effort} readOnly={!sheetAccess.canSave} onchange={(effort) => { form = { ...form, effort } }} />

    </div>
    <div class="space-y-6" hidden={section !== "rules"}>
      <RoleAppliedRules roleId={editingRole?.id ?? null} {policies} {models} loading={rulesLoading} failed={rulesFailed} />
    </div>
    </fieldset>
  </div>
    <div class="mt-6 flex flex-col gap-2 border-t border-[var(--border)] pt-6">
      {#if formError}
        <p class="text-sm text-[var(--ellmgate-error)]" role="alert">{formError}</p>
      {/if}
      <div class="flex items-center justify-end gap-3">
        {#if canDeleteRole}
          <button class="btn-ghost-destructive mr-auto" disabled={saving || deleting} onclick={() => { confirmingDelete = true }}>
            <Trash2 class="h-4 w-4" /> Delete role
          </button>
        {/if}
        <button class="btn-secondary" disabled={saving} onclick={() => goto("/roles")}>{sheetAccess.canSave ? "Cancel" : "Close"}</button>
        {#if sheetAccess.canSave}
          <button class="btn-primary" onclick={handleSave} disabled={saving || assigneesLoading || usersFailed || !form.name.trim()}>
            {saving ? "Saving…" : editingRole ? "Save changes" : "Create role"}
          </button>
        {/if}
      </div>
    </div>
  {/if}
</div>

{#if confirmingDelete && editingRole}
  <ConfirmDialog
    open={true}
    title="Delete role"
    message={`Delete the role "${editingRole.name}"? People who hold it lose its permissions. This cannot be undone.`}
    confirmLabel="Delete"
    onconfirm={handleDelete}
    oncancel={() => { confirmingDelete = false }}
  />
{/if}
