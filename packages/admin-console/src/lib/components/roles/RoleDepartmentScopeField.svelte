<script lang="ts">
  import type { ScopeDepartment } from "#lib/role-form-lookups.ts"

  let {
    departmentScopeId,
    departments,
    loading,
    failed,
    readOnly = false,
    onchange,
  }: {
    departmentScopeId: string
    departments: readonly ScopeDepartment[]
    loading: boolean
    failed: boolean
    readOnly?: boolean
    onchange: (next: string) => void
  } = $props()

  const unknownScope = $derived(
    departmentScopeId !== "" && !loading && !departments.some((department) => department.id === departmentScopeId),
  )
</script>

<div>
  <label for="role-department-scope" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">
    Department usage scope
  </label>
  <p class="text-xs text-[var(--ellmgate-text-secondary)] mb-2">
    Limits <strong>View department usage</strong> and <strong>Export chargeback</strong> to this department and the
    departments below it. Without a scope, View department usage cannot open usage reports and Export chargeback covers
    the whole organisation.
  </p>
  <select
    id="role-department-scope"
    class="select-field text-sm max-w-md"
    value={departmentScopeId}
    disabled={loading || readOnly}
    onchange={(e) => onchange(e.currentTarget.value)}
  >
    <option value="">No department scope</option>
    {#if unknownScope}
      <option value={departmentScopeId}>Unknown or archived department</option>
    {/if}
    {#each departments as department (department.id)}
      <option value={department.id}>{department.name} ({department.code})</option>
    {/each}
  </select>
  {#if failed}
    <p class="mt-1 text-xs text-[var(--ellmgate-error)]" role="alert">Departments could not be loaded.</p>
  {/if}
</div>
