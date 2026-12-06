<script lang="ts">
  import SearchInput from "#lib/components/SearchInput.svelte"
  import { Filter } from "@lucide/svelte"
  import type { UserKeysFilter, UserSortFilter, UserStatusFilter } from "#lib/user-management-filters.ts"
  import type { Department, Role, User } from "./user-directory.ts"

  let { users, filteredUsers, roles, departments, activeFilterCount, clearFilters, searchQuery = $bindable(), statusFilter = $bindable(), departmentFilter = $bindable(), roleFilter = $bindable(), keysFilter = $bindable(), neverLoggedInOnly = $bindable(), sortBy = $bindable() }: { users: readonly User[]; filteredUsers: readonly User[]; roles: readonly Role[]; departments: readonly Department[]; activeFilterCount: number; clearFilters: () => void; searchQuery: string; statusFilter: UserStatusFilter; departmentFilter: string; roleFilter: string; keysFilter: UserKeysFilter; neverLoggedInOnly: boolean; sortBy: UserSortFilter } = $props()
</script>

<div class="card p-4 space-y-4">
  <div class="flex flex-wrap items-center gap-3">
    <Filter class="h-4 w-4 text-slate-400 shrink-0" />
    <SearchInput
      bind:value={searchQuery}
      placeholder="Search by name, email, or key label…"
      maxWidth="min-w-[240px] flex-1 max-w-md"
    />
    <select
      value={statusFilter}
      onchange={(e) => {
        statusFilter = e.currentTarget.value as UserStatusFilter
      }}
      class="select-field text-sm py-1.5 w-auto min-w-[130px]"
      aria-label="Filter by status"
    >
      <option value="">All statuses</option>
      <option value="active">Active</option>
      <option value="disabled">Disabled</option>
    </select>
    <select
      value={departmentFilter}
      onchange={(e) => {
        departmentFilter = e.currentTarget.value
      }}
      class="select-field text-sm py-1.5 w-auto min-w-[160px]"
      aria-label="Filter by department"
    >
      <option value="">All departments</option>
      <option value="unassigned">Unassigned</option>
      {#each departments as department}
        <option value={department.id}>{department.name}</option>
      {/each}
    </select>
    <select
      value={roleFilter}
      onchange={(e) => {
        roleFilter = e.currentTarget.value
      }}
      class="select-field text-sm py-1.5 w-auto min-w-[150px]"
      aria-label="Filter by role"
    >
      <option value="">All roles</option>
      {#each roles as role}
        <option value={role.id}>{role.name}</option>
      {/each}
    </select>
    <select
      value={keysFilter}
      onchange={(e) => {
        keysFilter = e.currentTarget.value as UserKeysFilter
      }}
      class="select-field text-sm py-1.5 w-auto min-w-[140px]"
      aria-label="Filter by integration keys"
    >
      <option value="">All keys</option>
      <option value="with">Has keys</option>
      <option value="without">No keys</option>
    </select>
    <select
      value={sortBy}
      onchange={(e) => {
        sortBy = e.currentTarget.value as UserSortFilter
      }}
      class="select-field text-sm py-1.5 w-auto min-w-[150px]"
      aria-label="Sort users"
    >
      <option value="name">Name (A–Z)</option>
      <option value="last_login">Last login</option>
      <option value="created">Recently added</option>
      <option value="status">Status</option>
    </select>
  </div>
  <div class="flex flex-wrap items-center gap-4">
    <label class="inline-flex items-center gap-2 text-sm text-[var(--ellmgate-text-secondary)] cursor-pointer">
      <input
        type="checkbox"
        class="rounded border-slate-300"
        checked={neverLoggedInOnly}
        onchange={(e) => {
          neverLoggedInOnly = e.currentTarget.checked
        }}
      />
      Never logged in
    </label>
    {#if activeFilterCount > 0}
      <button type="button" class="btn-ghost" onclick={clearFilters}>
        Clear filters ({activeFilterCount})
      </button>
    {/if}
    {#if users.length > 0}
      <span class="text-xs text-[var(--ellmgate-text-secondary)] ml-auto">
        {filteredUsers.length} of {users.length} user{users.length === 1 ? "" : "s"}
        {#if activeFilterCount > 0}
          matching filters
        {/if}
      </span>
    {/if}
  </div>
</div>
