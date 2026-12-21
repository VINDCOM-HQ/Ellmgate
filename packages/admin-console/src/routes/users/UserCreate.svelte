<script lang="ts">
  import { beforeNavigate, goto } from "$app/navigation"
  import { page } from "$app/state"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { UserRequests } from "#lib/components/users/user-requests.ts"
  let newUserEmail = $state("")
  let newUserPassword = $state("")
  let creatingUser = $state(false)
  let formError = $state("")
  const dirty = $derived(newUserEmail.length > 0 || newUserPassword.length > 0)
  beforeNavigate((navigation) => {
    if (navigation.to?.url.pathname === page.url.pathname && !navigation.willUnload) return
    if (!dirty) return
    if (navigation.type === "leave" || !window.confirm("Discard unsaved user settings?")) navigation.cancel()
  })
  async function createMemberUser() {
    if (creatingUser) return
    const issue = UserRequests.localAccountIssue(newUserEmail, newUserPassword)
    if (issue) { formError = issue; return }
    creatingUser = true
    formError = ""
    try {
      const outcome = await UserRequests.createLocalUser(consoleFetch, newUserEmail, newUserPassword)
      if (!outcome.ok) { formError = outcome.message; return }
      addToast("User created. They must change the temporary password on first login.", "success")
      newUserEmail = ""
      newUserPassword = ""
      await goto("/users")
    } catch {
      formError = "User could not be created. Your entries have been kept."
    } finally {
      creatingUser = false
    }
  }
</script>
<svelte:head><title>Create user - {page.data.branding?.appName ?? "Admin Console"}</title></svelte:head>
<div class="mx-auto w-full max-w-3xl space-y-8 pb-6">
  <header class="space-y-3"><a href="/users" class="text-sm underline underline-offset-4">Back</a><h1 class="text-2xl font-semibold">Create user</h1><p class="text-sm text-[var(--muted-foreground)]">Create a local member account with a temporary password.</p>{#if dirty}<p role="status" class="text-sm text-[var(--muted-foreground)]">Unsaved changes</p>{/if}</header>
    <form class="space-y-6" onsubmit={(e) => { e.preventDefault(); void createMemberUser() }}>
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
      {#if formError}<p role="alert" class="text-sm text-[var(--destructive)]">{formError}</p>{/if}
      <div class="mt-6 flex flex-wrap gap-3 border-t border-[var(--border)] pt-6">
        <button type="button" class="btn-ghost" onclick={() => goto("/users")} disabled={creatingUser}>Cancel</button>
        <button type="submit" class="btn-primary" disabled={creatingUser}>
          {creatingUser ? "Creating…" : "Create user"}
        </button>
      </div>
    </form>
</div>
