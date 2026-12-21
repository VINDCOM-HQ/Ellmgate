<script lang="ts">
  import { allPages } from "#lib/console-pages.ts"
  import { readConsoleData } from "#lib/console-fetch.ts"
  import { z } from "zod"
  import { onMount } from "svelte"
  import { goto } from "$app/navigation"
  import { page } from "$app/state"
  import PageHeader from "#lib/components/PageHeader.svelte"
  import FilterBar from "#lib/components/filters/FilterBar.svelte"
  import FilterMenu from "#lib/components/filters/FilterMenu.svelte"
  import FilterSearch from "#lib/components/filters/FilterSearch.svelte"
  import RolesHelpSheet from "#lib/components/roles/RolesHelpSheet.svelte"
  import RolesList from "#lib/components/roles/RolesList.svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { identityProviderGroupsAccess } from "#lib/identity-provider-groups.ts"
  import { RoleActions } from "#lib/role-actions.ts"
  import { RoleRecordSchema, type RoleRecord } from "#lib/role-form.ts"
  import {
    DEFAULT_ROLE_FILTERS,
    countActiveRoleFilters,
    filterRoleOverviews,
    roleOverview,
    type RoleAccessFilter,
    type RoleAssignmentFilter,
    type RoleHolderSource,
    type RoleOverview,
    type RoleTypeFilter,
    RoleHolderSourceSchema,
    withHolderDetail,
  } from "#lib/roles-overview.ts"
  import { Plus, CircleHelp } from "@lucide/svelte"

  let roles: RoleRecord[] = $state([])
  let users: RoleHolderSource[] | null = $state(null)
  let loading = $state(true)
  let showHelp = $state(false)

  let query = $state(DEFAULT_ROLE_FILTERS.query)
  let typeFilter = $state<RoleTypeFilter>(DEFAULT_ROLE_FILTERS.type)
  let assignmentFilter = $state<RoleAssignmentFilter>(DEFAULT_ROLE_FILTERS.assignment)
  let accessFilter = $state<RoleAccessFilter>(DEFAULT_ROLE_FILTERS.access)

  const groupsAccess = $derived(identityProviderGroupsAccess(page.data))
  const viewerFlags = $derived<RoleActions.Flags>(page.data.permissionFlags ?? {})
  const canCreateRoles = $derived(RoleActions.canCreate(viewerFlags))

  const overviews = $derived(roles.map((role) => roleOverview(role, users, groupsAccess)))
  const filters = $derived({ query, type: typeFilter, assignment: assignmentFilter, access: accessFilter })
  const visible = $derived(filterRoleOverviews(overviews, filters))
  const activeFilterCount = $derived(countActiveRoleFilters(filters))
  const unassignedCount = $derived(overviews.filter((overview) => overview.who.kind === "nobody").length)

  const typeOptions: ReadonlyArray<{ value: RoleTypeFilter; label: string }> = [
    { value: "", label: "Any type" },
    { value: "system", label: "Built in" },
    { value: "custom", label: "Custom" },
  ]
  const assignmentOptions: ReadonlyArray<{ value: RoleAssignmentFilter; label: string }> = [
    { value: "", label: "Anyone" },
    { value: "assigned", label: "Held by someone" },
    { value: "unassigned", label: "Nobody yet" },
  ]
  const accessOptions: ReadonlyArray<{ value: RoleAccessFilter; label: string }> = [
    { value: "", label: "Any access" },
    { value: "admin", label: "Console access" },
    { value: "apps", label: "Apps only" },
  ]

  async function fetchData<T>(url: string, schema: z.ZodType<T>): Promise<T[]> {
    return readConsoleData(await allPages(url), z.array(schema), "Request failed")
  }

  async function loadUsers(): Promise<RoleHolderSource[] | null> {
    try {
      return await fetchData("/api/v1/users", RoleHolderSourceSchema)
    } catch {
      return null
    }
  }

  async function loadRoles() {
    try {
      const [loadedRoles, loadedUsers] = await Promise.all([fetchData("/api/v1/roles", RoleRecordSchema), loadUsers()])
      roles = loadedRoles
      users = withHolderDetail(loadedUsers)
    } catch {
      addToast("Failed to load roles.", "error")
    } finally {
      loading = false
    }
  }

  onMount(loadRoles)

  function openEditor(role: RoleRecord | null) {
    void goto(role ? `/roles/${encodeURIComponent(role.id)}` : "/roles/new")
  }

  function openOverview(overview: RoleOverview) {
    openEditor(overview.role)
  }

  function clearFilters() {
    query = DEFAULT_ROLE_FILTERS.query
    typeFilter = DEFAULT_ROLE_FILTERS.type
    assignmentFilter = DEFAULT_ROLE_FILTERS.assignment
    accessFilter = DEFAULT_ROLE_FILTERS.access
  }

</script>

<svelte:head>
  <title>Roles - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-5">
  <PageHeader title="Roles" description="Who can do what in this console and in Ellmgate apps. People get every role that applies to them.">
    {#snippet actions()}
      <button class="icon-btn order-last" onclick={() => { showHelp = true }} aria-label="Help" title="How roles work">
        <CircleHelp class="h-4 w-4" />
      </button>
      {#if canCreateRoles}
        <button class="btn-primary flex items-center gap-2 order-[900]" onclick={() => openEditor(null)}>
          <Plus class="h-4 w-4" /> Create role
        </button>
      {/if}
    {/snippet}
  </PageHeader>

  {#if !canCreateRoles}
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">{RoleActions.READ_ONLY_MESSAGE}</p>
  {/if}

  {#if !loading && unassignedCount > 0}
    <button
      type="button"
      class="flex items-center gap-2 text-xs text-[var(--ellmgate-text-secondary)] hover:text-[var(--ellmgate-text)]"
      onclick={() => { assignmentFilter = "unassigned" }}
    >
      <span class="status-dot" data-tone="amber" aria-hidden="true"></span>
      {unassignedCount} {unassignedCount === 1 ? "role is" : "roles are"} not held by anyone yet
    </button>
  {/if}

  <FilterBar shown={visible.length} total={roles.length} noun={{ one: "role", many: "roles" }} activeCount={activeFilterCount} onClear={clearFilters}>
    {#snippet search()}
      <FilterSearch bind:value={query} placeholder="Search roles, people or permissions" label="Search roles" />
    {/snippet}
    {#snippet filters()}
      <FilterMenu label="Access" bind:value={accessFilter} options={accessOptions} defaultValue="" />
      <FilterMenu label="Held by" bind:value={assignmentFilter} options={assignmentOptions} defaultValue="" />
      <FilterMenu label="Type" bind:value={typeFilter} options={typeOptions} defaultValue="" />
    {/snippet}
  </FilterBar>

  <RolesList overviews={visible} {loading} filtered={activeFilterCount > 0} onOpen={openOverview} />
</div>



<RolesHelpSheet bind:open={showHelp} ssoConfigured={page.data.ssoConfigured === true} />
