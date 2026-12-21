<script lang="ts">
  import FilterBar from "#lib/components/filters/FilterBar.svelte"
  import FilterMenu from "#lib/components/filters/FilterMenu.svelte"
  import FilterSearch from "#lib/components/filters/FilterSearch.svelte"
  import {
    countActiveIntegrationKeyFilters,
    defaultIntegrationKeyFilterState,
    type IntegrationKeyFilterState,
    type IntegrationKeyIpFilter,
    type IntegrationKeyModelsFilter,
    type IntegrationKeySortFilter,
    type IntegrationKeyStatusFilter,
  } from "#lib/integration-access-key-filters.ts"

  let { filters: keyFilters = $bindable(), roles, users, count, total }: {
    filters: IntegrationKeyFilterState
    roles: ReadonlyArray<{ id: string; name: string }>
    users: ReadonlyArray<{ id: string; displayName: string }>
    count: number
    total: number
  } = $props()

  const activeCount = $derived(countActiveIntegrationKeyFilters(keyFilters))

  const statusOptions: ReadonlyArray<{ value: IntegrationKeyStatusFilter; label: string }> = [
    { value: "", label: "Any status" },
    { value: "active", label: "Active" },
    { value: "expired", label: "Expired" },
    { value: "revoked", label: "Revoked" },
  ]

  const roleOptions = $derived([
    { value: "", label: "Any role" },
    ...roles.map((role) => ({ value: role.id, label: role.name })),
  ])

  const userOptions = $derived([
    { value: "", label: "Any user" },
    { value: "unassigned", label: "Unassigned" },
    ...users.map((user) => ({ value: user.id, label: user.displayName })),
  ])

  const modelOptions: ReadonlyArray<{ value: IntegrationKeyModelsFilter; label: string }> = [
    { value: "", label: "Any model access" },
    { value: "restricted", label: "Model restricted" },
    { value: "all", label: "All allowed models" },
  ]

  const ipOptions: ReadonlyArray<{ value: IntegrationKeyIpFilter; label: string }> = [
    { value: "", label: "Any IP rule" },
    { value: "with", label: "Has IP allowlist" },
    { value: "without", label: "No IP allowlist" },
  ]

  const sortOptions: ReadonlyArray<{ value: IntegrationKeySortFilter; label: string }> = [
    { value: "platform", label: "Platform (A–Z)" },
    { value: "user", label: "Assigned user" },
    { value: "status", label: "Status" },
    { value: "created", label: "Recently created" },
    { value: "expires", label: "Expires soon" },
  ]

  function update<Key extends keyof IntegrationKeyFilterState>(field: Key, value: IntegrationKeyFilterState[Key]): void {
    keyFilters = { ...keyFilters, [field]: value }
  }
</script>

<FilterBar
  shown={count}
  {total}
  noun={{ one: "key", many: "keys" }}
  {activeCount}
  onClear={() => { keyFilters = defaultIntegrationKeyFilterState() }}
>
  {#snippet search()}
    <FilterSearch
      bind:value={() => keyFilters.searchQuery, (value) => update("searchQuery", value ?? "")}
      placeholder="Search keys"
      label="Search integration keys"
    />
  {/snippet}
  {#snippet filters()}
    <FilterMenu
      label="Status"
      bind:value={() => keyFilters.statusFilter, (value) => update("statusFilter", value)}
      options={statusOptions}
      defaultValue=""
    />
    <FilterMenu
      label="Role"
      bind:value={() => keyFilters.roleFilter, (value) => update("roleFilter", value)}
      options={roleOptions}
      defaultValue=""
      searchable={roles.length > 6}
    />
    <FilterMenu
      label="Assigned user"
      bind:value={() => keyFilters.assignedUserFilter, (value) => update("assignedUserFilter", value)}
      options={userOptions}
      defaultValue=""
      searchable={users.length > 6}
    />
    <FilterMenu
      label="Model access"
      bind:value={() => keyFilters.modelsFilter, (value) => update("modelsFilter", value)}
      options={modelOptions}
      defaultValue=""
    />
    <FilterMenu
      label="IP allowlist"
      bind:value={() => keyFilters.ipAllowlistFilter, (value) => update("ipAllowlistFilter", value)}
      options={ipOptions}
      defaultValue=""
    />
  {/snippet}
  {#snippet sort()}
    <FilterMenu
      label="Sort"
      bind:value={() => keyFilters.sortBy, (value) => update("sortBy", value)}
      options={sortOptions}
      defaultValue="platform"
      clearable={false}
      prefix={false}
      align="end"
    />
  {/snippet}
</FilterBar>
