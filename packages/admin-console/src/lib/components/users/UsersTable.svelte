<script lang="ts">
  import Badge from "#lib/components/Badge.svelte"
  import DataTable from "#lib/components/DataTable.svelte"
  import EmptyState from "#lib/components/EmptyState.svelte"
  import { Users } from "@lucide/svelte"
  import { formatDate, formatRelative, getAssignedKeys, isServiceAccount, type Role, type User } from "./user-directory.ts"
  import { UserActions } from "./user-actions.ts"

  let { users, filteredUsers, roles, loading, error, activeFilterCount, isCommunityMode, togglingId, viewerEmail, getDisplayRoleNames, openUserDetail, requestDeleteUser, toggleEnabled, actionLock }: { users: readonly User[]; filteredUsers: User[]; roles: readonly Role[]; loading: boolean; error: string; activeFilterCount: number; isCommunityMode: boolean; togglingId: string | null; viewerEmail: string; getDisplayRoleNames: (user: User) => string[]; openUserDetail: (user: User) => void; requestDeleteUser: (user: User) => void; toggleEnabled: (user: User) => void; actionLock: (user: User) => UserActions.Lock | null } = $props()
</script>

<DataTable
  {loading}
  empty={!error && users.length === 0}
  emptyMessage={error || (isCommunityMode ? "No users yet. Local accounts appear here once they are created." : "No users found. Users are auto-provisioned when they sign in via SSO.")}
  columns={7}
>
  {#snippet header()}
    <tr>
      <th>User</th>
      <th>Status</th>
      <th>Department</th>
      <th>Roles</th>
      <th>Keys</th>
      <th>Last Login</th>
      <th>Actions</th>
    </tr>
  {/snippet}

  {#if error}
    <tr><td colspan="7" class="px-5 py-12 text-center text-sm text-[var(--ellmgate-error)]">{error}</td></tr>
  {:else if filteredUsers.length === 0 && activeFilterCount > 0}
    <EmptyState icon={Users} colspan={7} title="No users match" message="No users match the current filters. Adjust or clear the filters to continue." />
  {:else}
    {#each filteredUsers as user}
      <tr
        class="cursor-pointer hover:bg-[color-mix(in_srgb,var(--ellmgate-primary)_6%,transparent)] transition-colors"
        onclick={() => openUserDetail(user)}
      >
        <td>
          <div class="flex items-center gap-3">
            <div class="w-8 h-8 rounded-full flex items-center justify-center text-sm font-medium text-white shrink-0"
              style="background: var(--gradient-primary)"
            >
              {user.displayName.charAt(0).toUpperCase()}
            </div>
            <div class="min-w-0">
              <div class="font-medium text-[var(--ellmgate-text)] truncate flex items-center gap-2">
                <a href={`/users/${encodeURIComponent(user.id)}`} onclick={(event) => event.stopPropagation()} class="truncate hover:underline">{user.displayName}</a>
                {#if isServiceAccount(user)}
                  <Badge variant="cyan">Service account</Badge>
                {/if}
              </div>
              <div class="text-xs text-[var(--ellmgate-text-secondary)] truncate">{user.email}</div>
            </div>
          </div>
        </td>
        <td>
          <Badge variant={user.enabled ? "green" : "red"}>
            {user.enabled ? "Active" : "Disabled"}
          </Badge>
          {#if user.suspendedAt}
            <Badge variant="amber">Suspended</Badge>
          {/if}
        </td>
        <td class="text-sm text-[var(--ellmgate-text-secondary)]">
          {#if user.primaryDepartment}
            <span class="font-medium text-[var(--ellmgate-text)]">{user.primaryDepartment.name}</span>
            <span class="block font-mono text-xs text-[var(--ellmgate-text-secondary)]">{user.primaryDepartment.code}</span>
          {:else}
            <span class="text-xs text-[var(--ellmgate-text-secondary)] italic">Unassigned</span>
          {/if}
        </td>
        <td class="text-sm text-[var(--ellmgate-text-secondary)]">
          {#each getDisplayRoleNames(user).slice(0, 2) as roleName}
            <span class="inline-block mr-1 px-2 py-0.5 rounded text-xs bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)] text-[var(--ellmgate-text)]">{roleName}</span>
          {/each}
          {#if getDisplayRoleNames(user).length > 2}
            <span class="text-xs text-[var(--ellmgate-text-secondary)]">+{getDisplayRoleNames(user).length - 2}</span>
          {/if}
          {#if getDisplayRoleNames(user).length === 0}
            <span class="text-xs text-[var(--ellmgate-text-secondary)] italic">No roles</span>
          {/if}
        </td>
        <td class="text-sm text-[var(--ellmgate-text-secondary)]">
          {#each getAssignedKeys(user).slice(0, 2) as key}
            <span
              class="inline-block mr-1 mb-1 px-2 py-0.5 rounded text-xs {key.revoked ? 'bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))] text-[var(--ellmgate-text-secondary)] line-through' : 'badge-cyan'}"
              title={key.revoked ? `${key.label} (revoked)` : key.label}
            >
              {key.label}
            </span>
          {/each}
          {#if getAssignedKeys(user).length > 2}
            <span class="text-xs text-[var(--ellmgate-text-secondary)]">+{getAssignedKeys(user).length - 2}</span>
          {/if}
          {#if getAssignedKeys(user).length === 0}
            <span class="text-xs text-[var(--ellmgate-text-secondary)] italic">None</span>
          {/if}
        </td>
        <td class="text-sm text-[var(--ellmgate-text-secondary)]">
          {#if user.lastLoginAt}
            <span title={formatDate(user.lastLoginAt)}>{formatRelative(user.lastLoginAt)}</span>
          {:else}
            <span class="text-[var(--ellmgate-text-secondary)] italic">Never</span>
          {/if}
        </td>
        <td>
          {#if isServiceAccount(user)}
            <span class="text-xs text-[var(--ellmgate-text-secondary)] italic" title="Revoke in Integration Keys">Manage in Keys</span>
          {:else if actionLock(user)}
            {@const lock = actionLock(user)}
            {#if lock}
              <span class="text-xs text-[var(--ellmgate-text-secondary)]" title={UserActions.lockMessage(lock)}>{UserActions.lockLabel(lock)}</span>
            {/if}
          {:else}
            <button
              class="{user.enabled ? 'btn-ghost-destructive' : 'btn-ghost text-[var(--ellmgate-success)]'}"
              disabled={togglingId === user.id}
              onclick={(e) => { e.stopPropagation(); toggleEnabled(user) }}
            >
              {#if togglingId === user.id}
                ...
              {:else}
                {user.enabled ? "Disable" : "Enable"}
              {/if}
            </button>
            {#if !user.isOwner && user.email.toLowerCase() !== viewerEmail.toLowerCase() && ((isCommunityMode && user.authSource === "local") || !user.lastLoginAt)}
              <button
                class="btn-ghost-destructive"
                title={!user.lastLoginAt && user.authSource !== "local" ? "Never signed in — safe to remove" : undefined}
                onclick={(e) => {
                  e.stopPropagation()
                  requestDeleteUser(user)
                }}
              >
                Delete
              </button>
            {/if}
          {/if}
        </td>
      </tr>
    {/each}
  {/if}
</DataTable>
