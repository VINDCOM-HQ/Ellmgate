<script lang="ts">
  import { Ticket } from "@lucide/svelte"
  import type { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
  import EmptyState from "#lib/components/EmptyState.svelte"
  import LoadingSkeleton from "#lib/components/LoadingSkeleton.svelte"
  import {
    formatTimestamp,
    tokenAction,
    tokenBadge,
    tokenClassLabel,
    usageLabel,
  } from "#lib/enrollment/enrollment-view.ts"

  let {
    tokens,
    hiddenCount,
    loading,
    onrevoke,
    ondelete,
    onshowdevices,
  }: {
    tokens: readonly EnrollmentToken.Info[]
    hiddenCount: number
    loading: boolean
    onrevoke: (token: EnrollmentToken.Info) => void
    ondelete: (token: EnrollmentToken.Info) => void
    onshowdevices: (token: EnrollmentToken.Info) => void
  } = $props()
</script>

<table class="data-table">
  <thead>
    <tr>
      <th>Label</th>
      <th>Type</th>
      <th>Status</th>
      <th>Devices</th>
      <th>Expires</th>
      <th>Created by</th>
      <th><span class="sr-only">Actions</span></th>
    </tr>
  </thead>
  <tbody>
    {#if loading}
      <LoadingSkeleton colspan={7} columns={7} />
    {:else if tokens.length === 0 && hiddenCount > 0}
      <EmptyState
        icon={Ticket}
        colspan={7}
        title="No active enrolment tokens"
        message={`${hiddenCount} inactive ${hiddenCount === 1 ? "token is" : "tokens are"} hidden.`}
      />
    {:else if tokens.length === 0}
      <EmptyState
        icon={Ticket}
        colspan={7}
        title="No enrolment tokens yet"
        message="Create a single-device token for one laptop, or a bulk token for an MDM rollout."
      />
    {:else}
      {#each tokens as token (token.id)}
        {@const badge = tokenBadge(token)}
        {@const action = tokenAction(token)}
        <tr>
          <td class="font-medium text-[var(--ellmgate-text)]">{token.label}</td>
          <td class="text-sm text-[var(--ellmgate-text-secondary)]">{tokenClassLabel(token.tokenClass)}</td>
          <td><span class={badge.className}>{badge.label}</span></td>
          <td class="text-sm tabular-nums text-[var(--ellmgate-text-secondary)]">{usageLabel(token)}</td>
          <td class="text-sm text-[var(--ellmgate-text-secondary)]">{formatTimestamp(token.expiresAt)}</td>
          <td class="text-sm text-[var(--ellmgate-text-secondary)]">{token.createdByEmail ?? "Unknown"}</td>
          <td>
            <div class="flex items-center justify-end gap-1.5">
              <button type="button" class="btn-ghost text-xs" onclick={() => onshowdevices(token)}>Devices</button>
              {#if action === "revoke"}
                <button type="button" class="btn-ghost-destructive text-xs" onclick={() => onrevoke(token)}>
                  Revoke token
                </button>
              {:else if action === "delete"}
                <button type="button" class="btn-ghost-destructive text-xs" onclick={() => ondelete(token)}>
                  Delete
                </button>
              {/if}
            </div>
          </td>
        </tr>
      {/each}
    {/if}
  </tbody>
</table>
