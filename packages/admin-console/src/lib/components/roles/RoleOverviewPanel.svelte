<script lang="ts">
  import { whoExplanation, type RoleOverview } from "#lib/roles-overview.ts"
  import { Check } from "@lucide/svelte"

  let { overview, onEditMembership }: { overview: RoleOverview; onEditMembership?: () => void } = $props()

  const holders = $derived(overview.who.holders)
</script>

<div class="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)]">
  <section class="card" aria-labelledby="role-overview-who">
    <div class="panel-header">
      <div>
        <h3 id="role-overview-who" class="panel-title">Who has it</h3>
        <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">{whoExplanation(overview.who)}</p>
      </div>
      {#if onEditMembership}
        <button type="button" class="btn-secondary shrink-0" onclick={onEditMembership}>Change</button>
      {/if}
    </div>
    <div class="px-5 pb-5">
      {#if holders === null}
        <p class="text-sm text-[var(--ellmgate-text-secondary)]">
          You can see who this role applies to, but not the people. Seeing them needs access to the user directory.
        </p>
      {:else if holders.length === 0}
        <p class="rounded-lg border border-dashed border-[var(--ellmgate-border)] px-4 py-6 text-center text-sm text-[var(--ellmgate-text-secondary)]">
          No one holds this role yet.
        </p>
      {:else}
        <table class="data-table overflow-hidden rounded-lg border border-[var(--ellmgate-border)]">
          <thead>
            <tr>
              <th>Person</th>
              <th>Email</th>
            </tr>
          </thead>
          <tbody>
            {#each holders as holder (holder.id)}
              <tr>
                <td class="text-[var(--ellmgate-text)]">{holder.name}</td>
                <td class="font-mono text-xs text-[var(--ellmgate-text-secondary)]">{holder.email}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      {/if}
    </div>
  </section>

  <section class="card" aria-labelledby="role-overview-grants">
    <div class="panel-header">
      <div>
        <h3 id="role-overview-grants" class="panel-title">What it allows</h3>
        <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">
          {#if overview.access === "admin"}
            Signs in to this console{overview.permissionCount > 0 ? ` with ${overview.permissionCount} console ${overview.permissionCount === 1 ? "permission" : "permissions"}` : ""}.
          {:else}
            Uses Ellmgate apps only. No console access.
          {/if}
        </p>
      </div>
    </div>
    <div class="px-5 pb-5">
      {#if overview.areas.length === 0}
        <p class="rounded-lg border border-dashed border-[var(--ellmgate-border)] px-4 py-6 text-center text-sm text-[var(--ellmgate-text-secondary)]">
          {overview.access === "admin" ? "Console sign-in only, with no other console permissions." : "No console permissions."}
        </p>
      {:else}
        <div class="grid gap-3 sm:grid-cols-2">
          {#each overview.areas as area (area.id)}
            <div class="rounded-lg border border-[var(--ellmgate-border)] p-4">
              <p class="mb-2 text-xs font-medium text-[var(--ellmgate-text-secondary)]">{area.label}</p>
              <ul class="space-y-1.5">
                {#each area.granted as label (label)}
                  <li class="flex items-start gap-2 text-sm text-[var(--ellmgate-text)]">
                    <Check class="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--ellmgate-primary)]" strokeWidth={2.5} aria-hidden="true" />
                    {label}
                  </li>
                {/each}
              </ul>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  </section>
</div>
