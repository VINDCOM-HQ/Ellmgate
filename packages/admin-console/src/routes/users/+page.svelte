<script lang="ts">
  import { allPages } from "#lib/console-pages.ts"
  import AddUserSheet from "#lib/components/users/AddUserSheet.svelte"
  import UsersTable from "#lib/components/users/UsersTable.svelte"
  import UsersFilterBar from "#lib/components/users/UsersFilterBar.svelte"
  import { consoleFetch, readConsoleData } from "#lib/console-fetch.ts"
  import UsersHelpSheet from "#lib/components/users/UsersHelpSheet.svelte"
  import {
    formatBgExpiry,
    formatDate,
    getAssignedKeys,
    isServiceAccount,
    matchedRoleIds,
    matchedRoles,
    usersPageDescription,
    type Department,
    type DepartmentMembership,
    type Role,
    type User,
  } from "#lib/components/users/user-directory.ts"
  import { z } from "zod"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import { refreshAll } from "$app/navigation"
  import PageHeader from "#lib/components/PageHeader.svelte"
  import Badge from "#lib/components/Badge.svelte"
  import Sheet from "#lib/components/Sheet.svelte"
  import ConfirmDialog from "#lib/components/ConfirmDialog.svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { Clock, Mail, Hash, Calendar, Shield, ShieldAlert, CircleHelp, KeyRound, UserPlus } from "@lucide/svelte"
  import UserAccountControls from "#lib/components/users/UserAccountControls.svelte"
  import { UserActions } from "#lib/components/users/user-actions.ts"
  import UserDepartmentField from "#lib/components/users/UserDepartmentField.svelte"
  import { UserRequests } from "#lib/components/users/user-requests.ts"
  import {
    countActiveUserFilters,
    defaultUserListFilterState,
    filterAndSortUsers,
    type UserKeysFilter,
    type UserSortFilter,
    type UserStatusFilter,
  } from "#lib/user-management-filters.ts"

  const UserSuspension = z.object({ suspendedAt: z.string().nullable(), suspendedBy: z.string().nullable() })

  let users: User[] = $state([])
  let roles: Role[] = $state([])
  let departments: Department[] = $state([])
  let userMemberships: DepartmentMembership[] = $state([])
  let selectedDepartmentId = $state("")
  let savingDepartment = $state(false)
  let loading = $state(true)
  let error = $state("")
  let selectedUser: User | null = $state(null)
  let sheetOpen = $state(false)
  let togglingId: string | null = $state(null)
  let searchQuery = $state("")
  let statusFilter = $state<UserStatusFilter>("")
  let departmentFilter = $state("")
  let roleFilter = $state("")
  let keysFilter = $state<UserKeysFilter>("")
  let neverLoggedInOnly = $state(false)
  let sortBy = $state<UserSortFilter>("name")
  let showHelp = $state(false)
  let showServiceAccounts = $state(false)
  let addUserOpen = $state(false)
  let newUserEmail = $state("")
  let newUserPassword = $state("")
  let creatingUser = $state(false)

  const isCommunityMode = $derived(page.data.authMode === "local")
  const roleNameById = $derived(Object.fromEntries(roles.map((r) => [r.id, r.name])))

  const viewerIsOwner = $derived(page.data.isOwner === true)
  const canManageDepartments = $derived(page.data.permissionFlags?.manage_departments === true)
  const viewerEmail = $derived((page.data.consoleUser?.email ?? "").toLowerCase())

  const viewer = $derived<UserActions.Viewer>({
    flags: page.data.permissionFlags ?? {},
    isOwner: viewerIsOwner,
    email: viewerEmail,
    isCommunityMode,
  })
  const canManageUsers = $derived(UserActions.canManageUsers(viewer))

  function actionLock(user: User): UserActions.Lock | null {
    return UserActions.lock(viewer, user, roles)
  }
  const bgActive = $derived(page.data.rlsBypass?.active === true)
  const bgExpiresAt: string | null = $derived(page.data.rlsBypass?.expiresAt ?? null)
  let bgShowArm = $state(false)
  let bgPassword = $state("")
  let bgBusy = $state(false)

  async function armBreakGlass() {
    if (bgBusy) return
    bgBusy = true
    try {
      const res = await consoleFetch("/api/v1/admin/rls-bypass", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bgPassword ? { password: bgPassword } : {}),
      })
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string }
        addToast(errorMessageOf(body, "Failed to arm RLS break-glass"), "error")
        return
      }
      bgPassword = ""
      bgShowArm = false
      addToast("RLS break-glass armed", "success")
      await refreshAll()
    } finally {
      bgBusy = false
    }
  }

  async function disarmBreakGlass() {
    if (bgBusy) return
    bgBusy = true
    try {
      const res = await consoleFetch("/api/v1/admin/rls-bypass", { method: "DELETE" })
      if (!res.ok) {
        addToast("Failed to disarm RLS break-glass", "error")
        return
      }
      addToast("RLS break-glass disarmed", "success")
      await refreshAll()
    } finally {
      bgBusy = false
    }
  }

  async function createMemberUser() {
    if (creatingUser) return
    const issue = UserRequests.localAccountIssue(newUserEmail, newUserPassword)
    if (issue) {
      addToast(issue, "error")
      return
    }
    creatingUser = true
    try {
      const outcome = await UserRequests.createLocalUser(consoleFetch, newUserEmail, newUserPassword)
      if (!outcome.ok) {
        addToast(outcome.message, "error")
        return
      }
      addToast("User created. They must change the temporary password on first login.", "success")
      addUserOpen = false
      newUserEmail = ""
      newUserPassword = ""
      await loadData()
    } catch {
      addToast("Failed to connect to the server.", "error")
    } finally {
      creatingUser = false
    }
  }

  async function loadData() {
    try {
      const usersUrl = showServiceAccounts ? "/api/v1/users?includeServiceAccounts=true" : "/api/v1/users"
      const [usersRes, rolesRes, departmentsRes] = await Promise.all([
        allPages(usersUrl),
        consoleFetch("/api/v1/roles"),
        consoleFetch("/api/v1/departments"),
      ])

      if (usersRes.ok) {
        const data = await usersRes.json()
        users = data.data ?? []
      } else if (usersRes.status === 401) {
        error = "Authentication failed. Please sign out and sign in again."
        return
      } else {
        const body = await usersRes.json().catch(() => null)
        error = errorMessageOf(body, `Failed to load users (${usersRes.status})`)
        return
      }

      if (rolesRes.ok) {
        const data = await rolesRes.json()
        roles = data.data ?? []
      }

      if (departmentsRes.ok) {
        const data = await departmentsRes.json()
        departments = data.data ?? []
      }
    } catch {
      error = "Failed to connect to the server."
    } finally {
      loading = false
    }
  }

  onMount(loadData)

  function openUserDetail(user: User) {
    selectedUser = user
    sheetOpen = true
    void loadUserDepartments(user.id)
  }

  async function loadUserDepartments(userId: string) {
    userMemberships = []
    selectedDepartmentId = ""
    try {
      const res = await consoleFetch(`/api/v1/users/${userId}/departments`)
      if (res.ok) {
        const json = await res.json()
        userMemberships = json.data ?? []
        const primary = userMemberships.find((m) => m.isPrimary && !m.effectiveTo)
        selectedDepartmentId = primary?.departmentId ?? ""
      }
    } catch { }
  }

  async function saveUserDepartment() {
    if (!selectedUser || !selectedDepartmentId || !canManageDepartments) return
    savingDepartment = true
    try {
      const outcome = await UserRequests.assignPrimaryDepartment(consoleFetch, selectedUser.id, selectedDepartmentId)
      if (outcome.ok) {
        addToast("Primary department assigned.")
        await loadUserDepartments(selectedUser.id)
        const assigned = departments.find((d) => d.id === selectedDepartmentId)
        if (assigned) {
          users = users.map((u) =>
            u.id === selectedUser!.id
              ? {
                  ...u,
                  primaryDepartment: { id: assigned.id, name: assigned.name, code: assigned.code },
                }
              : u,
          )
          selectedUser = {
            ...selectedUser,
            primaryDepartment: { id: assigned.id, name: assigned.name, code: assigned.code },
          }
        }
      } else {
        addToast(outcome.message, "error")
      }
    } finally {
      savingDepartment = false
    }
  }

  function getMatchedRoles(user: User): Role[] {
    return matchedRoles(user, roles)
  }

  function getDisplayRoleNames(user: User): string[] {
    if (isServiceAccount(user)) {
      const key = getAssignedKeys(user)[0]
      if (key) {
        return key.roleIds.map((id) => roleNameById[id] ?? id.slice(0, 8))
      }
    }
    return getMatchedRoles(user).map((role) => role.name)
  }

  async function toggleServiceAccounts(): Promise<void> {
    showServiceAccounts = !showServiceAccounts
    loading = true
    await loadData()
  }

  let userPendingDelete: User | null = $state(null)
  let confirmDeleteUserOpen = $state(false)

  function requestDeleteUser(user: User) {
    userPendingDelete = user
    confirmDeleteUserOpen = true
  }

  async function deleteUser() {
    const user = userPendingDelete
    if (!user) return
    try {
      const outcome = await UserRequests.remove(consoleFetch, user.id)
      if (outcome.ok) {
        users = users.filter((u) => u.id !== user.id)
        if (selectedUser?.id === user.id) selectedUser = null
        addToast(`${user.displayName} deleted.`)
      } else {
        addToast(outcome.message, "error")
      }
    } catch {
      addToast("Failed to delete user.", "error")
    } finally {
      userPendingDelete = null
    }
  }

  let userPendingSuspend: User | null = $state(null)
  let confirmSuspendOpen = $state(false)
  let suspendingId: string | null = $state(null)

  function requestSuspendUser(user: User) {
    userPendingSuspend = user
    confirmSuspendOpen = true
  }

  async function changeSuspension(user: User, suspend: boolean) {
    suspendingId = user.id
    try {
      const response = await consoleFetch(`/api/v1/users/${user.id}/suspension`, { method: suspend ? "POST" : "DELETE" })
      if (response.ok) {
        const patch = suspend
          ? await readConsoleData(response, UserSuspension, "Update failed").then((suspension) => ({
              suspendedAt: suspension.suspendedAt,
              suspendedBy: suspension.suspendedBy,
            }))
          : { suspendedAt: null, suspendedBy: null }
        users = users.map((u) => (u.id === user.id ? { ...u, ...patch } : u))
        if (selectedUser?.id === user.id) {
          selectedUser = { ...selectedUser, ...patch }
        }
        addToast(`${user.displayName} ${suspend ? "suspended" : "restored"}.`)
      } else {
        const err = await response.json().catch(() => ({ error: "Update failed" }))
        addToast(errorMessageOf(err, "Update failed"), "error")
      }
    } catch {
      addToast(suspend ? "Failed to suspend user." : "Failed to restore user.", "error")
    } finally {
      suspendingId = null
    }
  }

  async function confirmSuspend() {
    const user = userPendingSuspend
    confirmSuspendOpen = false
    userPendingSuspend = null
    if (user) await changeSuspension(user, true)
  }

  async function toggleEnabled(user: User) {
    togglingId = user.id
    try {
      const outcome = await UserRequests.setEnabled(consoleFetch, user.id, !user.enabled)
      if (outcome.ok) {
        const change = UserRequests.enabledChangeOf(outcome.body, !user.enabled)
        users = users.map((u) => (u.id === user.id ? { ...u, ...change } : u))
        if (selectedUser?.id === user.id) {
          selectedUser = { ...selectedUser, ...change }
        }
        addToast(`${user.displayName} ${user.enabled ? "disabled" : "enabled"}.`)
      } else {
        addToast(outcome.message, "error")
      }
    } catch {
      addToast("Failed to update user.", "error")
    } finally {
      togglingId = null
    }
  }

  const filterContext = $derived({
    roleIdsForUser: matchedRoleIds,
    assignedKeyLabels: (user: User) => getAssignedKeys(user).map((key) => key.label),
  })

  let filteredUsers = $derived(
    filterAndSortUsers(
      users,
      {
        searchQuery,
        statusFilter,
        departmentFilter,
        roleFilter,
        keysFilter,
        neverLoggedInOnly,
        sortBy,
      },
      filterContext,
    ),
  )

  const activeFilterCount = $derived(
    countActiveUserFilters({
      searchQuery,
      statusFilter,
      departmentFilter,
      roleFilter,
      keysFilter,
      neverLoggedInOnly,
      sortBy,
    }),
  )

  function clearFilters(): void {
    const defaults = defaultUserListFilterState()
    searchQuery = defaults.searchQuery
    statusFilter = defaults.statusFilter
    departmentFilter = defaults.departmentFilter
    roleFilter = defaults.roleFilter
    keysFilter = defaults.keysFilter
    neverLoggedInOnly = defaults.neverLoggedInOnly
    sortBy = defaults.sortBy
  }

  let activeCount = $derived(users.filter((u) => u.enabled).length)
  let disabledCount = $derived(users.filter((u) => !u.enabled).length)
</script>

<svelte:head>
  <title>Users - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <PageHeader
    title="User Management"
    description={usersPageDescription(isCommunityMode)}
  >
    {#snippet actions()}
      {#if UserActions.canAddUsers(viewer)}
        <button class="btn-primary flex items-center gap-2 order-[900]" onclick={() => { addUserOpen = true }} title="Create a local member account">
          <UserPlus class="h-4 w-4" /> Add user
        </button>
      {/if}
      <button class="icon-btn order-last" onclick={() => { showHelp = true }} aria-label="Help" title="How to manage users">
        <CircleHelp class="h-4 w-4" />
      </button>
      <button
        class="btn-ghost {showServiceAccounts ? 'text-cyan-600 dark:text-cyan-400' : ''}"
        onclick={toggleServiceAccounts}
        title="Show integration service accounts"
      >
        {showServiceAccounts ? "Hide service accounts" : "Show service accounts"}
      </button>
      {#if !loading && users.length > 0}
        <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400 text-sm">
          <span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
          {activeCount} active
        </span>
        {#if disabledCount > 0}
          <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-400 text-sm">
            <span class="w-1.5 h-1.5 rounded-full bg-red-500"></span>
            {disabledCount} disabled
          </span>
        {/if}
      {/if}
    {/snippet}
  </PageHeader>

  {#if !loading && !error}
    <UsersFilterBar {users} {filteredUsers} {roles} {departments} {activeFilterCount} {clearFilters} bind:searchQuery bind:statusFilter bind:departmentFilter bind:roleFilter bind:keysFilter bind:neverLoggedInOnly bind:sortBy />
  {/if}

  {#if !canManageUsers}
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">{UserActions.lockMessage("manage_users_required")}</p>
  {/if}

  <UsersTable {users} {filteredUsers} {roles} {loading} {error} {activeFilterCount} {isCommunityMode} {togglingId} {viewerEmail} {getDisplayRoleNames} {openUserDetail} {requestDeleteUser} {toggleEnabled} {actionLock} />

  {#if !loading && !error && users.length > 0}
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">
      {#if isCommunityMode}
        Local user accounts are managed here. Create users with a temporary password and assign roles from the Roles
        page; users sign in with their email and password.
      {:else}
        Users are synced from your identity provider on first login. Role assignments are based on IdP group membership
        configured in the Roles page.
      {/if}
    </p>
  {/if}
</div>

{#if UserActions.canAddUsers(viewer)}
  <AddUserSheet bind:addUserOpen bind:newUserEmail bind:newUserPassword {creatingUser} {createMemberUser} />
{/if}

<Sheet bind:open={sheetOpen} title={selectedUser?.displayName ?? "User"} description={selectedUser?.email ?? ""} width="lg">
  {#snippet content()}
    {#if selectedUser}
      {@const user = selectedUser}
      <div class="p-6 space-y-6">
        <UserAccountControls
          {user}
          lock={actionLock(user)}
          canResetPassword={UserActions.canResetPassword(viewer, user, roles)}
          toggling={togglingId === user.id}
          suspending={suspendingId === user.id}
          onToggleEnabled={() => toggleEnabled(user)}
          onSuspend={() => requestSuspendUser(user)}
          onRestore={() => changeSuspension(user, false)}
        />

        {#if user.isOwner}
          <div>
            <h3 class="text-xs font-semibold text-[var(--ellmgate-text-secondary)] uppercase tracking-wider mb-3 flex items-center gap-2">
              <ShieldAlert class="h-3.5 w-3.5" /> Super Admin
            </h3>
            <div class="flex items-center gap-2 mb-3">
              <span
                class="inline-flex items-center gap-1 rounded-md bg-[color-mix(in_srgb,var(--ellmgate-accent)_14%,transparent)] px-2 py-0.5 text-xs font-medium text-[var(--ellmgate-accent)]"
              >
                Owner · Super Admin
              </span>
            </div>
            {#if viewerIsOwner}
              <div class="rounded-lg border border-[var(--ellmgate-border)] p-3 space-y-3">
                <p class="text-xs text-[var(--ellmgate-text-secondary)]">
                  RLS break-glass temporarily bypasses row-level tenant isolation for your session across the gateway
                  and console databases. It auto-expires and every use is recorded in the audit trail.
                </p>
                {#if bgActive}
                  <div class="flex items-center justify-between gap-3">
                    <span class="flex items-center gap-1.5 text-sm text-red-600 dark:text-red-400">
                      <ShieldAlert class="h-4 w-4" /> Active, expires {formatBgExpiry(bgExpiresAt)}
                    </span>
                    <button type="button" class="btn-secondary" onclick={disarmBreakGlass} disabled={bgBusy}>
                      Disarm
                    </button>
                  </div>
                {:else if bgShowArm && isCommunityMode}
                  <div class="space-y-2">
                    <label class="block text-xs font-medium text-[var(--ellmgate-text)]" for="bg-password">
                      Confirm your password to arm
                    </label>
                    <input
                      id="bg-password"
                      type="password"
                      class="input-field text-sm"
                      bind:value={bgPassword}
                      autocomplete="current-password"
                      placeholder="Current password"
                    />
                    <div class="flex items-center gap-2">
                      <button
                        type="button"
                        class="btn-primary"
                        onclick={armBreakGlass}
                        disabled={bgBusy || bgPassword.length === 0}
                      >
                        {bgBusy ? "Arming…" : "Arm break-glass"}
                      </button>
                      <button
                        type="button"
                        class="btn-secondary"
                        onclick={() => {
                          bgShowArm = false
                          bgPassword = ""
                        }}
                        disabled={bgBusy}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                {:else}
                  <button
                    type="button"
                    class="btn-secondary"
                    onclick={() => (isCommunityMode ? (bgShowArm = true) : armBreakGlass())}
                    disabled={bgBusy}
                  >
                    Unlock RLS (break-glass)…
                  </button>
                {/if}
              </div>
            {/if}
          </div>
        {/if}

        <div>
          <h3 class="text-xs font-semibold text-[var(--ellmgate-text-secondary)] uppercase tracking-wider mb-3 flex items-center gap-2">
            <Hash class="h-3.5 w-3.5" /> Identity
          </h3>
          <dl class="space-y-3">
            <div class="flex items-start justify-between gap-4">
              <dt class="text-sm text-[var(--ellmgate-text-secondary)] shrink-0">IdP User ID</dt>
              <dd class="font-mono text-xs text-[var(--ellmgate-text)] select-all text-right break-all">{user.idpUserId || user.entraObjectId}</dd>
            </div>
            <div class="flex items-start justify-between gap-4">
              <dt class="text-sm text-[var(--ellmgate-text-secondary)] shrink-0">Internal ID</dt>
              <dd class="font-mono text-xs text-[var(--ellmgate-text)] select-all text-right break-all">{user.id}</dd>
            </div>
            <div class="flex items-start justify-between gap-4">
              <dt class="text-sm text-[var(--ellmgate-text-secondary)] shrink-0 flex items-center gap-1.5"><Mail class="h-3.5 w-3.5" /> Email</dt>
              <dd class="text-sm text-[var(--ellmgate-text)]">{user.email}</dd>
            </div>
          </dl>
        </div>

        <div>
          <h3 class="text-xs font-semibold text-[var(--ellmgate-text-secondary)] uppercase tracking-wider mb-3 flex items-center gap-2">
            <Calendar class="h-3.5 w-3.5" /> Timestamps
          </h3>
          <dl class="space-y-3">
            <div class="flex items-center justify-between">
              <dt class="text-sm text-[var(--ellmgate-text-secondary)]">First seen</dt>
              <dd class="text-sm text-[var(--ellmgate-text)]">{formatDate(user.createdAt)}</dd>
            </div>
            <div class="flex items-center justify-between">
              <dt class="text-sm text-[var(--ellmgate-text-secondary)] flex items-center gap-1.5"><Clock class="h-3.5 w-3.5" /> Last login</dt>
              <dd class="text-sm text-[var(--ellmgate-text)]">{formatDate(user.lastLoginAt)}</dd>
            </div>
            <div class="flex items-center justify-between">
              <dt class="text-sm text-[var(--ellmgate-text-secondary)]">Updated</dt>
              <dd class="text-sm text-[var(--ellmgate-text)]">{formatDate(user.updatedAt)}</dd>
            </div>
          </dl>
        </div>

        <div>
          <h3 class="text-xs font-semibold text-[var(--ellmgate-text-secondary)] uppercase tracking-wider mb-3 flex items-center gap-2">
            <KeyRound class="h-3.5 w-3.5" /> Integration Access Keys
          </h3>
          {#if getAssignedKeys(user).length === 0}
            <p class="text-sm text-[var(--ellmgate-text-secondary)] italic">No integration keys assigned to this user.</p>
          {:else}
            <div class="space-y-2">
              {#each getAssignedKeys(user) as key}
                <div class="flex items-center justify-between gap-3 rounded-lg border border-[var(--ellmgate-border)] px-3 py-2">
                  <div class="min-w-0">
                    <p class="text-sm font-medium text-[var(--ellmgate-text)] truncate">{key.label}</p>
                    <p class="font-mono text-xs text-slate-400 truncate">{key.id}</p>
                  </div>
                  <Badge variant={key.revoked ? "gray" : "cyan"}>
                    {key.revoked ? "Revoked" : "Active"}
                  </Badge>
                </div>
              {/each}
            </div>
            <a href="/integration-access-keys" class="inline-block mt-3 text-xs text-blue-600 dark:text-blue-400 hover:underline">
              Manage integration keys
            </a>
          {/if}
        </div>

        <div>
          <h3 class="text-xs font-semibold text-[var(--ellmgate-text-secondary)] uppercase tracking-wider mb-3 flex items-center gap-2">
            <Shield class="h-3.5 w-3.5" /> Matched Roles
          </h3>
          {#if getMatchedRoles(user).length === 0}
            <p class="text-sm text-[var(--ellmgate-text-secondary)] italic">No roles matched. This user has no role-based permissions.</p>
          {:else}
            <div class="space-y-2">
              {#each getMatchedRoles(user) as role}
                <div class="flex items-center gap-2">
                  <Badge variant={role.isSystem ? "purple" : "gray"}>
                    {role.name}
                  </Badge>
                  {#if role.isSystem}
                    <span class="text-xs text-slate-400">system</span>
                  {/if}
                </div>
              {/each}
            </div>
            <p class="mt-3 text-xs text-slate-400">
              A role matches when the user is assigned to it, was in one of its IdP groups at their last sign-in, or it
              applies to everyone by default.
            </p>
          {/if}
        </div>

        <UserDepartmentField
          {departments}
          memberships={userMemberships}
          primaryDepartment={user.primaryDepartment}
          bind:selectedDepartmentId
          saving={savingDepartment}
          canManage={canManageDepartments}
          onSave={saveUserDepartment}
        />
      </div>
    {/if}
  {/snippet}
</Sheet>

<UsersHelpSheet bind:open={showHelp} />

<ConfirmDialog
  bind:open={confirmSuspendOpen}
  title="Suspend user"
  message={`Suspend ${userPendingSuspend?.displayName ?? "this user"}? Their model requests are refused at the gateway, their apps cannot load configuration, and their console sessions end. You can restore them at any time.`}
  confirmLabel="Suspend"
  onconfirm={confirmSuspend}
/>

<ConfirmDialog
  bind:open={confirmDeleteUserOpen}
  title="Delete user"
  message={`Permanently delete ${userPendingDelete?.displayName ?? "this user"}? Their account and role assignments are removed and they can no longer sign in. This cannot be undone.`}
  confirmLabel="Delete"
  onconfirm={deleteUser}
/>
