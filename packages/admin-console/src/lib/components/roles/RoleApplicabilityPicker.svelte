<script lang="ts">
  import { untrack } from "svelte"
  import UserMultiSelect from "#lib/components/form/UserMultiSelect.svelte"
  import {
    CONSOLE_OWNER_GROUP_ID,
    CONSOLE_OWNER_GROUP_LABEL,
    parseGroupIds,
    type ApplicabilityChoice,
    type IdentityProviderGroupsAccess,
    type RoleApplicability,
  } from "#lib/role-form.ts"
  import type { DirectoryUser } from "#lib/role-form-lookups.ts"

  let {
    applicability,
    choices,
    users,
    usersLoading,
    assignedUserIds,
    groupIds,
    groupsAccess,
    droppedAssigneeCount,
    onApplicabilityChange,
    onUsersChange,
    onGroupsChange,
  }: {
    applicability: RoleApplicability
    choices: readonly ApplicabilityChoice[]
    users: readonly DirectoryUser[]
    usersLoading: boolean
    assignedUserIds: readonly string[]
    groupIds: readonly string[]
    groupsAccess: IdentityProviderGroupsAccess
    droppedAssigneeCount: number
    onApplicabilityChange: (value: RoleApplicability) => void
    onUsersChange: (ids: string[]) => void
    onGroupsChange: (ids: string[]) => void
  } = $props()

  const BUILT_IN_GROUP_LABELS: Readonly<Record<string, string>> = {
    [CONSOLE_OWNER_GROUP_ID]: CONSOLE_OWNER_GROUP_LABEL,
  }

  let groupText = $state(untrack(() => groupIds.join("\n")))
</script>

<fieldset class="space-y-3">
  <legend class="text-sm font-medium text-[var(--ellmgate-text)] mb-2">Who this role applies to</legend>
  <div class="grid gap-2 {choices.length === 3 ? 'md:grid-cols-3' : 'md:grid-cols-2'}">
    {#each choices as choice (choice.value)}
      <label
        class="flex flex-col gap-1 rounded-lg border p-3 text-sm transition-colors {choice.disabled
          ? 'cursor-not-allowed border-[var(--ellmgate-border)] opacity-60'
          : applicability === choice.value
            ? 'cursor-pointer border-[var(--ellmgate-primary)] bg-[color-mix(in_srgb,var(--ellmgate-primary)_8%,transparent)]'
            : 'cursor-pointer border-[var(--ellmgate-border)] hover:border-[var(--ellmgate-primary)]'}"
      >
        <span class="flex items-center gap-2 font-medium text-[var(--ellmgate-text)]">
          <input
            type="radio"
            name="role-applicability"
            value={choice.value}
            checked={applicability === choice.value}
            disabled={choice.disabled === true}
            onchange={() => onApplicabilityChange(choice.value)}
          />
          {choice.label}
        </span>
        <span class="text-xs text-[var(--ellmgate-text-secondary)]">{choice.description}</span>
        {#if choice.note}
          <span class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">{choice.note}</span>
        {/if}
      </label>
    {/each}
  </div>

  {#if applicability === "explicit_subjects"}
    <UserMultiSelect {users} selected={assignedUserIds} loading={usersLoading} onchange={onUsersChange} id="role-users" />
    {#if droppedAssigneeCount > 0}
      <p class="text-xs text-[var(--ellmgate-warning)]">
        {droppedAssigneeCount} current {droppedAssigneeCount === 1 ? "assignment belongs" : "assignments belong"} to someone who is disabled or hasn't signed in yet. Saving removes {droppedAssigneeCount === 1 ? "it" : "them"}.
      </p>
    {/if}
  {:else if applicability === "explicit_groups" && groupsAccess === "unavailable"}
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">
      Read only. The console owner account keeps this role when you save.
    </p>
  {:else if applicability === "explicit_groups"}
    <div>
      <label for="role-groups" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">
        Identity provider group IDs (one per line)
      </label>
      <textarea
        id="role-groups"
        bind:value={groupText}
        rows="3"
        class="input-field font-mono text-sm"
        placeholder="e.g. a1b2c3d4-e5f6-7890-abcd-ef1234567890"
        oninput={() => onGroupsChange(parseGroupIds(groupText))}
      ></textarea>
      {#if groupIds.some((id) => BUILT_IN_GROUP_LABELS[id])}
        <ul class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">
          {#each groupIds.filter((id) => BUILT_IN_GROUP_LABELS[id]) as id (id)}
            <li><code class="font-mono">{id}</code>: {BUILT_IN_GROUP_LABELS[id]}</li>
          {/each}
        </ul>
      {/if}
      <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">
        {groupsAccess === "available"
          ? "Use the group object IDs your identity provider puts in the sign-in token."
          : "No identity provider is configured, so only built-in groups match. Switch to Specific users to pick people instead."}
      </p>
    </div>
  {:else}
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">Everyone who signs in to this organisation receives this role.</p>
  {/if}
</fieldset>
