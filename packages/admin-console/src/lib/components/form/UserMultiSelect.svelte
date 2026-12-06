<script lang="ts">
  import { X } from "@lucide/svelte"
  import SearchInput from "#lib/components/SearchInput.svelte"
  import { searchUsers, type DirectoryUser } from "#lib/role-form-lookups.ts"

  let {
    users,
    selected,
    onchange,
    id = "user-multi-select",
    loading = false,
  }: {
    users: readonly DirectoryUser[]
    selected: readonly string[]
    onchange: (ids: string[]) => void
    id?: string
    loading?: boolean
  } = $props()

  const RESULT_LIMIT = 50

  let query = $state("")

  const selectedSet = $derived(new Set(selected))
  const usersById = $derived(new Map(users.map((user) => [user.id, user])))
  const selectedUsers = $derived(selected.map((userId) => usersById.get(userId)).filter((user) => user !== undefined))
  const matches = $derived(searchUsers(users, query).filter((user) => !selectedSet.has(user.id)))
  const shown = $derived(matches.slice(0, RESULT_LIMIT))

  function add(userId: string) {
    onchange([...selected, userId])
  }

  function remove(userId: string) {
    onchange(selected.filter((candidate) => candidate !== userId))
  }
</script>

<div class="space-y-3">
  {#if selectedUsers.length > 0}
    <ul class="flex flex-wrap gap-2" aria-label="Selected users">
      {#each selectedUsers as user (user.id)}
        <li class="inline-flex items-center gap-1.5 rounded-full border border-[var(--ellmgate-border)] bg-[var(--ellmgate-surface)] py-1 pl-3 pr-1.5 text-xs text-[var(--ellmgate-text)]">
          <span class="font-medium">{user.displayName}</span>
          <span class="text-[var(--ellmgate-text-secondary)]">{user.email}</span>
          <button
            type="button"
            class="rounded-full p-0.5 text-[var(--ellmgate-text-secondary)] hover:text-[var(--ellmgate-error)]"
            aria-label="Remove {user.displayName}"
            onclick={() => remove(user.id)}
          >
            <X class="h-3.5 w-3.5" />
          </button>
        </li>
      {/each}
    </ul>
  {:else}
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">No users picked yet.</p>
  {/if}

  <div id={id}>
    <SearchInput bind:value={query} placeholder="Search people by name or email" maxWidth="max-w-md" />
  </div>

  <div class="max-h-56 overflow-y-auto rounded-lg border border-[var(--ellmgate-border)]" role="listbox" aria-multiselectable="true" aria-label="People you can add">
    {#if loading}
      <p class="px-3 py-2.5 text-xs text-[var(--ellmgate-text-secondary)]">Loading people...</p>
    {:else if shown.length === 0}
      <p class="px-3 py-2.5 text-xs text-[var(--ellmgate-text-secondary)]">
        {query.trim() ? "Nobody matches that search." : "Everyone in the directory is already picked."}
      </p>
    {:else}
      {#each shown as user (user.id)}
        <button
          type="button"
          role="option"
          aria-selected="false"
          class="flex w-full items-center justify-between gap-3 border-b border-[var(--ellmgate-border)] px-3 py-2 text-left text-sm last:border-b-0 hover:bg-[color-mix(in_srgb,var(--ellmgate-primary)_6%,transparent)]"
          onclick={() => add(user.id)}
        >
          <span class="min-w-0">
            <span class="block truncate font-medium text-[var(--ellmgate-text)]">{user.displayName}</span>
            <span class="block truncate text-xs text-[var(--ellmgate-text-secondary)]">{user.email}</span>
          </span>
          <span class="shrink-0 text-xs text-[var(--ellmgate-primary)]">Add</span>
        </button>
      {/each}
      {#if matches.length > shown.length}
        <p class="px-3 py-2 text-xs text-[var(--ellmgate-text-secondary)]">
          {matches.length - shown.length} more. Narrow the search to find them.
        </p>
      {/if}
    {/if}
  </div>
</div>
