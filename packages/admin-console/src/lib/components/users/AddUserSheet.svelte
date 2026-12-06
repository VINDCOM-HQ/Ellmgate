<script lang="ts">
  import Sheet from "#lib/components/Sheet.svelte"

  let { addUserOpen = $bindable(), newUserEmail = $bindable(), newUserPassword = $bindable(), creatingUser, createMemberUser }: { addUserOpen: boolean; newUserEmail: string; newUserPassword: string; creatingUser: boolean; createMemberUser: () => void } = $props()
</script>

<Sheet bind:open={addUserOpen} title="Add user" description="Create a local member account with a temporary password." width="md">
  {#snippet content()}
    <form class="p-6 space-y-5" onsubmit={(e) => { e.preventDefault(); void createMemberUser() }}>
      <label class="block space-y-1.5">
        <span class="text-sm font-medium text-[var(--ellmgate-text)]">Email</span>
        <input
          type="email"
          class="input-field w-full"
          autocomplete="off"
          bind:value={newUserEmail}
          required
          disabled={creatingUser}
        />
      </label>
      <label class="block space-y-1.5">
        <span class="text-sm font-medium text-[var(--ellmgate-text)]">Temporary password</span>
        <input
          type="password"
          class="input-field w-full"
          autocomplete="new-password"
          minlength="12"
          bind:value={newUserPassword}
          required
          disabled={creatingUser}
        />
        <span class="text-xs text-[var(--ellmgate-text-secondary)]">12 to 128 characters. The user must change it on first login.</span>
      </label>
      <div class="flex justify-end gap-2 pt-2">
        <button type="button" class="btn-ghost" onclick={() => { addUserOpen = false }} disabled={creatingUser}>Cancel</button>
        <button type="submit" class="btn-primary" disabled={creatingUser}>
          {creatingUser ? "Creating…" : "Create user"}
        </button>
      </div>
    </form>
  {/snippet}
</Sheet>
