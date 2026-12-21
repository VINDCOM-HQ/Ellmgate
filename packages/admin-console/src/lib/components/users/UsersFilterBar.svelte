<script lang="ts">
  import FilterBar from "#lib/components/filters/FilterBar.svelte"
  import FilterMenu from "#lib/components/filters/FilterMenu.svelte"
  import FilterSearch from "#lib/components/filters/FilterSearch.svelte"
  import FilterToggle from "#lib/components/filters/FilterToggle.svelte"
  import type { UserKeysFilter, UserSortFilter, UserStatusFilter } from "#lib/user-management-filters.ts"
  import type { Department, Role, User } from "./user-directory.ts"

  let {
    users,
    filteredUsers,
    roles,
    departments,
    activeFilterCount,
    clearFilters,
    searchQuery = $bindable(),
    statusFilter = $bindable(),
    departmentFilter = $bindable(),
    roleFilter = $bindable(),
    keysFilter = $bindable(),
    neverLoggedInOnly = $bindable(),
    sortBy = $bindable(),
  }: {
    users: readonly User[]
    filteredUsers: readonly User[]
    roles: readonly Role[]
    departments: readonly Department[]
    activeFilterCount: number
    clearFilters: () => void
    searchQuery: string
    statusFilter: UserStatusFilter
    departmentFilter: string
    roleFilter: string
    keysFilter: UserKeysFilter
    neverLoggedInOnly: boolean
    sortBy: UserSortFilter
  } = $props()

  const statusOptions: ReadonlyArray<{ value: UserStatusFilter; label: string }> = [
    { value: "", label: "Any status" },
    { value: "active", label: "Active" },
    { value: "disabled", label: "Disabled" },
  ]

  const departmentOptions = $derived([
    { value: "", label: "Any department" },
    { value: "unassigned", label: "Unassigned" },
    ...departments.map((department) => ({ value: department.id, label: department.name })),
  ])

  const roleOptions = $derived([
    { value: "", label: "Any role" },
    ...roles.map((role) => ({ value: role.id, label: role.name })),
  ])

  const keyOptions: ReadonlyArray<{ value: UserKeysFilter; label: string }> = [
    { value: "", label: "Any" },
    { value: "with", label: "Has keys" },
    { value: "without", label: "No keys" },
  ]

  const sortOptions: ReadonlyArray<{ value: UserSortFilter; label: string }> = [
    { value: "name", label: "Name (A–Z)" },
    { value: "last_login", label: "Last login" },
    { value: "created", label: "Recently added" },
    { value: "status", label: "Status" },
  ]
</script>

<FilterBar
  shown={filteredUsers.length}
  total={users.length}
  noun={{ one: "user", many: "users" }}
  activeCount={activeFilterCount}
  onClear={clearFilters}
>
  {#snippet search()}
    <FilterSearch bind:value={searchQuery} placeholder="Search name, email or key label" label="Search users" />
  {/snippet}
  {#snippet filters()}
    <FilterMenu label="Status" bind:value={statusFilter} options={statusOptions} defaultValue="" />
    <FilterMenu
      label="Department"
      bind:value={departmentFilter}
      options={departmentOptions}
      defaultValue=""
      searchable={departments.length > 6}
    />
    <FilterMenu label="Role" bind:value={roleFilter} options={roleOptions} defaultValue="" searchable={roles.length > 6} />
    <FilterMenu label="Keys" bind:value={keysFilter} options={keyOptions} defaultValue="" />
    <FilterToggle label="Never signed in" bind:pressed={neverLoggedInOnly} />
  {/snippet}
  {#snippet sort()}
    <FilterMenu label="Sort" bind:value={sortBy} options={sortOptions} defaultValue="name" clearable={false} prefix={false} align="end" />
  {/snippet}
</FilterBar>
