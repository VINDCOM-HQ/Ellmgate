<script lang="ts">
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import { identityProviderGroupsAvailable } from "#lib/identity-provider-groups.ts"
  import { ArrowDown, ArrowUp, Trash2 } from "@lucide/svelte"
  import UserSelect, { type UserOption } from "#lib/components/form/UserSelect.svelte"
  import RoleSelect, { type RoleOption } from "#lib/components/form/RoleSelect.svelte"
  import FormSelect from "#lib/components/form/FormSelect.svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { requestJson, sendJson } from "./api"
  import { AgentsMdViews } from "@vindcom/platform-core/schemas/agents-md-views"
  import {
    moveRow,
    removeRow,
    roleAssignmentsBody,
    sameRoleOrder,
    type RoleAssignmentRow,
    type TemplateSummary,
  } from "./agents-md-form"

  type UserAssignment = { userId: string; displayName: string; email: string; templateId: string; templateName: string }
  type Assignments = {
    users: UserAssignment[]
    roles: (RoleAssignmentRow & { templateName: string; priority: number })[]
    defaultTemplateId: string | null
  }

  let {
    templates,
    users,
    roles,
    onchanged,
  }: { templates: TemplateSummary[]; users: UserOption[]; roles: RoleOption[]; onchanged: () => void } = $props()

  let assignments: Assignments = $state({ users: [], roles: [], defaultTemplateId: null })
  let roleRows: RoleAssignmentRow[] = $state([])
  let newUserId = $state("")
  let newUserTemplateId = $state("")
  let newRoleId = $state("")
  let newRoleTemplateId = $state("")
  let defaultTemplateId = $state("")
  let busy = $state(false)

  const roleOrderDirty = $derived(!sameRoleOrder(roleRows, assignments.roles))
  const roleName = $derived(new Map(roles.map((role) => [role.id, role.name])))
  const templateName = $derived(new Map(templates.map((template) => [template.id, template.name])))

  export async function reload() {
    const result = await requestJson(AgentsMdViews.Assignments, "/api/v1/agents-md/assignments")
    if (!result.ok) {
      addToast(result.error, "error")
      return
    }
    assignments = result.data
    roleRows = result.data.roles.map((row) => ({ roleId: row.roleId, roleName: row.roleName, templateId: row.templateId }))
    defaultTemplateId = result.data.defaultTemplateId ?? ""
  }

  onMount(() => {
    void reload()
  })

  async function mutate(url: string, method: string, body: unknown, success: string) {
    busy = true
    const result = await sendJson(url, method, body)
    busy = false
    if (!result.ok) {
      addToast(result.error, "error")
      return false
    }
    addToast(success)
    await reload()
    onchanged()
    return true
  }

  async function assignUser() {
    if (!newUserId || !newUserTemplateId) return
    const done = await mutate(
      `/api/v1/agents-md/assignments/users/${newUserId}`,
      "PATCH",
      { templateId: newUserTemplateId },
      "User assignment saved.",
    )
    if (done) {
      newUserId = ""
      newUserTemplateId = ""
    }
  }

  function unassignUser(userId: string) {
    void mutate(`/api/v1/agents-md/assignments/users/${userId}`, "DELETE", undefined, "User assignment removed.")
  }

  function addRole() {
    if (!newRoleId || !newRoleTemplateId) return
    roleRows = [...roleRows, { roleId: newRoleId, roleName: roleName.get(newRoleId) ?? newRoleId, templateId: newRoleTemplateId }]
    newRoleId = ""
    newRoleTemplateId = ""
  }

  function setRoleTemplate(index: number, templateId: string) {
    roleRows = roleRows.map((row, position) => (position === index ? { ...row, templateId } : row))
  }

  function saveRoleOrder() {
    void mutate("/api/v1/agents-md/assignments/roles", "PATCH", roleAssignmentsBody(roleRows), "Role order saved.")
  }

  function saveDefault() {
    void mutate(
      "/api/v1/agents-md/default",
      "PATCH",
      { templateId: defaultTemplateId === "" ? null : defaultTemplateId },
      "Organisation default saved.",
    )
  }
</script>

<div class="space-y-8">
  <section class="card p-5 space-y-3">
    <h2 class="text-base font-semibold text-[var(--ellmgate-text)]">How a template is chosen</h2>
    <ol class="list-decimal pl-5 text-sm text-[var(--ellmgate-text-secondary)] space-y-1">
      <li>A template assigned directly to the user always wins.</li>
      <li>Otherwise, the first role in the ordered list below that the user belongs to.</li>
      <li>Otherwise, the organisation default.</li>
      <li>Otherwise, nothing is written and any existing file is left alone.</li>
    </ol>
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">
      {#if identityProviderGroupsAvailable(page.data)}
        Roles come from IdP group mapping, which needs SSO (Enterprise Edition). In Community Edition, users get roles by
        direct role assignment or the tenant default role.
      {:else}
        Users get roles by direct role assignment on the Roles page, or from roles that apply to everyone.
      {/if}
    </p>
  </section>

  <section class="space-y-3">
    <h2 class="text-base font-semibold text-[var(--ellmgate-text)]">Users</h2>
    <div class="flex flex-wrap items-end gap-3">
      <div class="min-w-[16rem]"><UserSelect bind:value={newUserId} {users} id="agents-md-user" /></div>
      <div class="min-w-[14rem]">
        <FormSelect bind:value={newUserTemplateId} id="agents-md-user-template">
          <option value="">Select a template</option>
          {#each templates as template (template.id)}<option value={template.id}>{template.name}</option>{/each}
        </FormSelect>
      </div>
      <button class="btn-primary" disabled={busy || !newUserId || !newUserTemplateId} onclick={assignUser}>Assign</button>
    </div>
    {#if assignments.users.length === 0}
      <p class="text-sm text-[var(--ellmgate-text-secondary)]">No users have a direct assignment.</p>
    {:else}
      <ul class="card divide-y divide-[var(--ellmgate-border)]">
        {#each assignments.users as row (row.userId)}
          <li class="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
            <span><span class="font-medium text-[var(--ellmgate-text)]">{row.displayName}</span> <span class="text-[var(--ellmgate-text-secondary)]">{row.email}</span></span>
            <span class="flex items-center gap-3">
              <span>{row.templateName}</span>
              <button class="btn-ghost-destructive" disabled={busy} onclick={() => unassignUser(row.userId)} aria-label={`Remove assignment for ${row.displayName}`}>
                <Trash2 class="h-3 w-3" />
              </button>
            </span>
          </li>
        {/each}
      </ul>
    {/if}
  </section>

  <section class="space-y-3">
    <h2 class="text-base font-semibold text-[var(--ellmgate-text)]">Roles (in priority order)</h2>
    <div class="flex flex-wrap items-end gap-3">
      <div class="min-w-[16rem]"><RoleSelect bind:value={newRoleId} {roles} exclude={roleRows.map((row) => row.roleId)} id="agents-md-role" /></div>
      <div class="min-w-[14rem]">
        <FormSelect bind:value={newRoleTemplateId} id="agents-md-role-template">
          <option value="">Select a template</option>
          {#each templates as template (template.id)}<option value={template.id}>{template.name}</option>{/each}
        </FormSelect>
      </div>
      <button class="btn-ghost" disabled={!newRoleId || !newRoleTemplateId} onclick={addRole}>Add to list</button>
    </div>
    {#if roleRows.length === 0}
      <p class="text-sm text-[var(--ellmgate-text-secondary)]">No roles have an assignment.</p>
    {:else}
      <ol class="card divide-y divide-[var(--ellmgate-border)]">
        {#each roleRows as row, index (row.roleId)}
          <li class="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
            <span class="flex items-center gap-3">
              <span class="font-mono text-xs text-[var(--ellmgate-text-secondary)]">{index + 1}</span>
              <span class="font-medium text-[var(--ellmgate-text)]">{row.roleName}</span>
            </span>
            <span class="flex items-center gap-2">
              <FormSelect value={row.templateId} onchange={(e: Event) => setRoleTemplate(index, (e.currentTarget as HTMLSelectElement).value)} aria-label={`Template for ${row.roleName}`}>
                {#each templates as template (template.id)}<option value={template.id}>{templateName.get(template.id)}</option>{/each}
              </FormSelect>
              <button class="icon-btn" disabled={index === 0} onclick={() => (roleRows = moveRow(roleRows, index, -1))} aria-label={`Move ${row.roleName} up`}><ArrowUp class="h-4 w-4" /></button>
              <button class="icon-btn" disabled={index === roleRows.length - 1} onclick={() => (roleRows = moveRow(roleRows, index, 1))} aria-label={`Move ${row.roleName} down`}><ArrowDown class="h-4 w-4" /></button>
              <button class="btn-ghost-destructive" onclick={() => (roleRows = removeRow(roleRows, index))} aria-label={`Remove ${row.roleName}`}><Trash2 class="h-3 w-3" /></button>
            </span>
          </li>
        {/each}
      </ol>
    {/if}
    <button class="btn-primary" disabled={busy || !roleOrderDirty} onclick={saveRoleOrder} data-testid="agents-md-save-order">Save order</button>
  </section>

  <section class="space-y-3">
    <h2 class="text-base font-semibold text-[var(--ellmgate-text)]">Organisation default</h2>
    <div class="flex flex-wrap items-end gap-3">
      <div class="min-w-[16rem]">
        <FormSelect bind:value={defaultTemplateId} id="agents-md-default">
          <option value="">No default</option>
          {#each templates as template (template.id)}<option value={template.id}>{template.name}</option>{/each}
        </FormSelect>
      </div>
      <button class="btn-primary" disabled={busy || defaultTemplateId === (assignments.defaultTemplateId ?? "")} onclick={saveDefault}>Save default</button>
    </div>
  </section>
</div>
