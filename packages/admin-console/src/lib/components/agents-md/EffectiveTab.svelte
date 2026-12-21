<script lang="ts">
  import { page } from "$app/state"
  import { identityProviderGroupsAvailable } from "#lib/identity-provider-groups.ts"
  import UserSelect, { type UserOption } from "#lib/components/form/UserSelect.svelte"
  import Badge from "#lib/components/Badge.svelte"
  import { requestJson } from "./api"
  import { AgentsMdViews } from "@vindcom/platform-core/schemas/agents-md-views"
  import { describeSource, shortSha } from "./agents-md-form"

  type EffectiveResult = {
    user: { id: string; displayName: string; email: string }
    matchedRoles: { id: string; name: string }[]
    groupsTested: string[]
    effective: {
      templateId: string
      name: string
      sha256: string
      bytes: number
      source: "user" | "role" | "default"
      roleId?: string
    } | null
  }

  let { users }: { users: UserOption[] } = $props()

  let userId = $state("")
  let groups = $state("")
  let loading = $state(false)
  let error: string | null = $state(null)
  let result: EffectiveResult | null = $state(null)

  function roleNameFor(view: EffectiveResult | null): string | undefined {
    const roleId = view?.effective?.roleId
    return roleId ? view.matchedRoles.find((role) => role.id === roleId)?.name : undefined
  }

  const winningRoleName = $derived(roleNameFor(result))
  const groupsLicensed = $derived(identityProviderGroupsAvailable(page.data))

  async function lookup() {
    if (!userId) return
    loading = true
    error = null
    const params = new URLSearchParams({ userId })
    if (groupsLicensed && groups.trim()) params.set("groups", groups.trim())
    const response = await requestJson(AgentsMdViews.Effective, `/api/v1/agents-md/effective?${params.toString()}`)
    loading = false
    if (response.ok) {
      result = response.data
    } else {
      result = null
      error = response.error
    }
  }
</script>

<div class="space-y-4">
  <p class="text-sm text-[var(--ellmgate-text-secondary)]">
    {#if groupsLicensed}
      Check which template a user receives. The console cannot see the groups a user's identity provider sends at sign-in,
      so roles mapped from IdP groups are not included unless you enter those groups below.
    {:else}
      Check which template a user receives.
    {/if}
  </p>
  <div class="flex flex-wrap items-end gap-3">
    <div class="min-w-[16rem]">
      <label for="agents-md-effective-user" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">User</label>
      <UserSelect bind:value={userId} {users} id="agents-md-effective-user" />
    </div>
    {#if groupsLicensed}
      <div class="min-w-[16rem] flex-1">
        <label for="agents-md-effective-groups" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">
          Test with groups (optional, comma separated)
        </label>
        <input id="agents-md-effective-groups" class="input-field w-full" bind:value={groups} placeholder="engineering, platform-team" />
      </div>
    {/if}
    <button class="btn-primary" disabled={!userId || loading} onclick={lookup}>{loading ? "Checking" : "Check"}</button>
  </div>

  {#if error}
    <div class="alert-warning rounded-lg border px-4 py-3 text-sm">{error}</div>
  {/if}

  {#if result}
    <div class="card p-5 space-y-3" data-testid="agents-md-effective-result">
      <div class="text-sm text-[var(--ellmgate-text)]">
        <span class="font-medium">{result.user.displayName}</span>
        <span class="text-[var(--ellmgate-text-secondary)]">{result.user.email}</span>
      </div>
      {#if result.effective}
        <div class="flex flex-wrap items-center gap-3">
          <span class="text-base font-semibold text-[var(--ellmgate-text)]">{result.effective.name}</span>
          <Badge variant="blue">{describeSource(result.effective.source, winningRoleName)}</Badge>
        </div>
        <div class="text-xs text-[var(--ellmgate-text-secondary)]">
          {result.effective.bytes.toLocaleString("en-AU")} bytes, fingerprint
          <span class="font-mono">{shortSha(result.effective.sha256)}</span>
        </div>
      {:else}
        <p class="text-sm text-[var(--ellmgate-text-secondary)]">
          No template applies. Nothing is written for this user and any existing AGENTS.md file is left as it is.
        </p>
      {/if}
      <div class="text-xs text-[var(--ellmgate-text-secondary)]">
        Matched roles:
        {result.matchedRoles.length === 0 ? "none" : result.matchedRoles.map((role) => role.name).join(", ")}
      </div>
    </div>
  {/if}
</div>
