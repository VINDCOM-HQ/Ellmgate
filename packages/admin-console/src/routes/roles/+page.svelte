<script lang="ts">
  import { allPages } from "#lib/console-pages.ts"
  import { consoleFetch, readConsoleData } from "#lib/console-fetch.ts"
  import { z } from "zod"
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import PageHeader from "#lib/components/PageHeader.svelte"
  import Badge from "#lib/components/Badge.svelte"
  import Sheet from "#lib/components/Sheet.svelte"
  import ConfirmDialog from "#lib/components/ConfirmDialog.svelte"
  import RoleApplicabilityPicker from "#lib/components/roles/RoleApplicabilityPicker.svelte"
  import RolePermissionChecklist from "#lib/components/roles/RolePermissionChecklist.svelte"
  import { builtInRoleDescription } from "#lib/built-in-roles.ts"
  import RoleEffortPolicyFields from "#lib/components/roles/RoleEffortPolicyFields.svelte"
  import RoleDepartmentScopeField from "#lib/components/roles/RoleDepartmentScopeField.svelte"
  import RoleAppliedRules from "#lib/components/roles/RoleAppliedRules.svelte"
  import RolesHelpSheet from "#lib/components/roles/RolesHelpSheet.svelte"
  import RolesTable from "#lib/components/roles/RolesTable.svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { notifyGettingStartedChanged } from "#lib/getting-started/events.ts"
  import { RoleActions } from "#lib/role-actions.ts"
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
  import { Plus, CircleHelp } from "@lucide/svelte"

  let roles: RoleRecord[] = $state([])
  let loading = $state(true)
  let saving = $state(false)
  let editingRole: RoleRecord | null = $state(null)
  let sheetOpen = $state(false)
  let sheetKey = $state(0)
  let deleteConfirmId: string | null = $state(null)
  let showHelp = $state(false)
  let form: RoleFormState = $state(emptyRoleForm())
  let formError: string | null = $state(null)
  let droppedAssigneeCount = $state(0)
  let assigneesLoading = $state(false)

  let users: DirectoryUser[] = $state([])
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

  const ssoConfigured = $derived(page.data.ssoConfigured === true)
  const viewerFlags = $derived<RoleActions.Flags>(page.data.permissionFlags ?? {})
  const canCreateRoles = $derived(RoleActions.canCreate(viewerFlags))
  const sheetAccess = $derived(RoleActions.sheetAccess(viewerFlags, editingRole))
  const choices = $derived(applicabilityChoices(ssoConfigured, form.applicability))
  const pendingDeleteRole = $derived(deleteConfirmId ? roles.find((r) => r.id === deleteConfirmId) : null)

  async function fetchData<T>(url: string, schema: z.ZodType<T>): Promise<T[]> {
    return readConsoleData(await allPages(url), z.array(schema), "Request failed")
  }

  async function loadRoles() {
    try {
      roles = await fetchData("/api/v1/roles", RoleRecordSchema)
    } catch {
      addToast("Failed to load roles.", "error")
    } finally {
      loading = false
    }
  }

  async function loadUsers() {
    try {
      users = assignableUsers(await fetchData("/api/v1/users", DirectoryUserSchema))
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

  onMount(() => {
    void loadRoles()
    void loadDepartments()
    usersReady = loadUsers()
    void loadRules()
  })

  function openSheet(role: RoleRecord | null) {
    editingRole = role
    form = role ? roleToForm(role, []) : emptyRoleForm()
    formError = null
    droppedAssigneeCount = 0
    sheetKey += 1
    sheetOpen = true
    if (role) void loadAssignees(role)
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
      addToast("Failed to load the users assigned to this role.", "error")
    } finally {
      assigneesLoading = false
    }
  }

  async function handleSave() {
    if (!sheetAccess.canSave) return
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
      sheetOpen = false
      editingRole = null
      loading = true
      await loadRoles()
    } catch {
      formError = friendlyRoleError(undefined)
    } finally {
      saving = false
    }
  }

  async function handleDelete(id: string) {
    try {
      const response = await consoleFetch(`/api/v1/roles/${id}`, { method: "DELETE" })
      if (!response.ok) {
        addToast(await roleRefusalMessage(response), "error")
        return
      }
      roles = roles.filter((r) => r.id !== id)
      addToast("Role deleted.")
      notifyGettingStartedChanged({ source: "task" })
      deleteConfirmId = null
      if (editingRole?.id === id) {
        sheetOpen = false
        editingRole = null
      }
    } catch {
      addToast("Failed to delete role.", "error")
    }
  }
</script>

<svelte:head>
  <title>Roles - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <PageHeader
    title="Role Builder"
    description="Decide who gets which console permissions and agent effort cap. People receive every role that applies to them."
  >
    {#snippet actions()}
      <button class="icon-btn order-last" onclick={() => { showHelp = true }} aria-label="Help" title="How to configure roles">
        <CircleHelp class="h-4 w-4" />
      </button>
      {#if canCreateRoles}
        <button class="btn-primary flex items-center gap-2 order-[900]" onclick={() => openSheet(null)}>
          <Plus class="h-4 w-4" /> Create Role
        </button>
      {/if}
    {/snippet}
  </PageHeader>

  {#if !canCreateRoles}
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">{RoleActions.READ_ONLY_MESSAGE}</p>
  {/if}

  <RolesTable
    {roles}
    {loading}
    canDelete={(role) => RoleActions.canDelete(viewerFlags, role)}
    onOpen={openSheet}
    onRequestDelete={(id) => { deleteConfirmId = id }}
  />
</div>

<Sheet
  bind:open={sheetOpen}
  title={editingRole ? `Edit: ${editingRole.name}` : "Create Role"}
  description={editingRole ? "Change who gets this role and what it grants." : "Define a new role."}
  width="xl"
>
  {#snippet content()}
    <div class="p-6 space-y-6">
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
          <p class="text-sm text-[var(--ellmgate-text-secondary)]">{appliesToSummary(editingRole)}</p>
        </div>
      {:else}
      {#key sheetKey}
        <RoleApplicabilityPicker
          applicability={form.applicability}
          {choices}
          {users}
          usersLoading={usersLoading || assigneesLoading}
          assignedUserIds={form.assignedUserIds}
          groupIds={form.groupIds}
          {ssoConfigured}
          {droppedAssigneeCount}
          onApplicabilityChange={(value) => { form = { ...form, applicability: value } }}
          onUsersChange={(ids) => { form = { ...form, assignedUserIds: ids } }}
          onGroupsChange={(ids) => { form = { ...form, groupIds: ids } }}
        />
      {/key}
      {/if}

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

      <RoleEffortPolicyFields effort={form.effort} readOnly={!sheetAccess.canSave} onchange={(effort) => { form = { ...form, effort } }} />

      <RoleAppliedRules roleId={editingRole?.id ?? null} {policies} {models} loading={rulesLoading} failed={rulesFailed} />
    </div>
  {/snippet}

  {#snippet footer()}
    <div class="flex flex-col gap-2 px-6 py-4">
      {#if formError}
        <p class="text-sm text-[var(--ellmgate-error)]" role="alert">{formError}</p>
      {/if}
      <div class="flex items-center justify-end gap-3">
        <button class="btn-secondary" onclick={() => { sheetOpen = false }}>{sheetAccess.canSave ? "Cancel" : "Close"}</button>
        {#if sheetAccess.canSave}
          <button class="btn-primary" onclick={handleSave} disabled={saving || assigneesLoading || !form.name.trim()}>
            {saving ? "Saving..." : editingRole ? "Save Changes" : "Create Role"}
          </button>
        {/if}
      </div>
    </div>
  {/snippet}
</Sheet>

{#if deleteConfirmId}
  <ConfirmDialog
    open={true}
    title="Delete Role"
    message={`Are you sure you want to delete the role "${pendingDeleteRole?.name ?? ""}"? This action cannot be undone.`}
    confirmLabel="Delete"
    onconfirm={() => {
      if (deleteConfirmId) handleDelete(deleteConfirmId)
    }}
    oncancel={() => { deleteConfirmId = null }}
  />
{/if}

<RolesHelpSheet bind:open={showHelp} {ssoConfigured} />
