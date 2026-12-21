<script lang="ts">
  import type { RoleOverview } from "#lib/roles-overview.ts"
  import { AppWindow, ChevronRight, ShieldCheck } from "@lucide/svelte"

  let {
    overviews,
    loading,
    filtered,
    onOpen,
  }: {
    overviews: readonly RoleOverview[]
    loading: boolean
    filtered: boolean
    onOpen: (overview: RoleOverview) => void
  } = $props()

  const sections = $derived([
    {
      id: "admin",
      title: "Console administration",
      caption: "Can sign in to this console",
      items: overviews.filter((overview) => overview.access === "admin"),
    },
    {
      id: "apps",
      title: "App access",
      caption: "Ellmgate apps only, no console",
      items: overviews.filter((overview) => overview.access === "apps"),
    },
  ])

  function initials(name: string): string {
    return (
      name
        .split(/[\s@._-]+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((part) => part.charAt(0).toUpperCase())
        .join("") || "?"
    )
  }
</script>

{#if loading}
  <div class="card divide-y divide-[var(--ellmgate-border)]" aria-busy="true">
    {#each [0, 1, 2, 3] as row (row)}
      <div class="flex items-center gap-4 px-5 py-4">
        <div class="skeleton h-9 w-9 rounded-full"></div>
        <div class="flex-1 space-y-2">
          <div class="skeleton h-3.5 w-48"></div>
          <div class="skeleton h-3 w-80 max-w-full"></div>
        </div>
      </div>
    {/each}
  </div>
{:else if overviews.length === 0}
  <div class="card flex flex-col items-center gap-2 px-6 py-12 text-center">
    <p class="text-sm font-medium text-[var(--ellmgate-text)]">{filtered ? "No roles match these filters" : "No roles yet"}</p>
    <p class="text-sm text-[var(--ellmgate-text-secondary)]">
      {filtered ? "Change or clear the filters to see more roles." : "Create a role to decide who can do what."}
    </p>
  </div>
{:else}
  <div class="space-y-6">
    {#each sections as section (section.id)}
      {#if section.items.length > 0}
        <section aria-labelledby="roles-{section.id}" class="card overflow-hidden">
          <header class="roles-section-header">
            <h2 id="roles-{section.id}" class="panel-title">{section.title}</h2>
            <span class="text-xs text-[var(--ellmgate-text-secondary)]">{section.caption}</span>
            <span class="ml-auto font-mono text-xs text-[var(--ellmgate-text-secondary)]">{section.items.length}</span>
          </header>
          <ul class="divide-y divide-[var(--ellmgate-border)]">
            {#each section.items as overview (overview.role.id)}
              {@const holders = overview.who.holders ?? []}
              <li>
                <button type="button" class="role-row" onclick={() => onOpen(overview)} aria-label="Open {overview.role.name}">
                  <span class="role-row-icon" data-access={overview.access} aria-hidden="true">
                    {#if overview.access === "admin"}
                      <ShieldCheck class="h-4 w-4" strokeWidth={1.9} />
                    {:else}
                      <AppWindow class="h-4 w-4" strokeWidth={1.9} />
                    {/if}
                  </span>

                  <span class="role-row-name">
                    <span class="flex items-center gap-2">
                      <span class="truncate font-medium text-[var(--ellmgate-text)]">{overview.role.name}</span>
                      {#if !overview.role.isSystem}
                        <span class="badge badge-gray">Custom</span>
                      {/if}
                    </span>
                    {#if overview.description}
                      <span class="block truncate text-xs text-[var(--ellmgate-text-secondary)]" title={overview.description}>
                        {overview.description}
                      </span>
                    {/if}
                  </span>

                  <span class="role-row-who">
                    {#if overview.who.kind === "nobody"}
                      <span class="status-dot" data-tone="amber" aria-hidden="true"></span>
                      <span class="text-[var(--ellmgate-text-secondary)]">Nobody yet</span>
                    {:else if overview.who.kind === "everyone"}
                      <span class="role-avatar role-avatar-all" aria-hidden="true">All</span>
                      <span>Everyone</span>
                    {:else}
                      {#if holders.length > 0}
                        <span class="role-avatar-stack" aria-hidden="true">
                          {#each holders.slice(0, 3) as holder (holder.id)}
                            <span class="role-avatar" title={holder.name}>{initials(holder.name)}</span>
                          {/each}
                        </span>
                      {/if}
                      <span class="truncate">
                        {#if overview.who.kind === "people" && holders.length > 0}
                          {holders.length === 1 ? holders[0].name : `${holders[0].name} +${holders.length - 1}`}
                        {:else}
                          {overview.who.label}
                        {/if}
                      </span>
                    {/if}
                  </span>

                  <span class="role-row-grants">
                    {#if overview.areas.length === 0}
                      <span class="text-[var(--ellmgate-text-secondary)]">
                        {overview.access === "admin" ? "Sign-in only" : "No console permissions"}
                      </span>
                    {:else}
                      {#each overview.areas.slice(0, 2) as area (area.id)}
                        <span class="role-area-chip">{area.label}</span>
                      {/each}
                      {#if overview.areas.length > 2}
                        <span class="role-area-chip">+{overview.areas.length - 2}</span>
                      {/if}
                    {/if}
                  </span>

                  <ChevronRight class="h-4 w-4 shrink-0 text-[var(--ellmgate-text-secondary)]" strokeWidth={2} aria-hidden="true" />
                </button>
              </li>
            {/each}
          </ul>
        </section>
      {/if}
    {/each}
  </div>
{/if}
