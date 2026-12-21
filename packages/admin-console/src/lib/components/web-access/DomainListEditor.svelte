<script lang="ts">
  import { X } from "@lucide/svelte"
  import { withDomain, withoutDomain } from "./domain-list"

  let {
    id,
    title,
    description,
    placeholder,
    domains,
    tone,
    emptyText,
    onchange,
  }: {
    id: string
    title: string
    description: string
    placeholder: string
    domains: readonly string[]
    tone: "blocked" | "allowed"
    emptyText: string
    onchange: (next: string[]) => void
  } = $props()

  let draft = $state("")

  function add() {
    const next = withDomain(domains, draft)
    if (next !== domains) onchange([...next])
    draft = ""
  }
</script>

<div class="card p-6 space-y-4" data-testid="{id}-card">
  <div class="flex flex-wrap items-center gap-2">
    <h3 id="{id}-title" class="text-base font-medium text-[var(--ellmgate-text)]">{title}</h3>
    <span class="badge badge-gray tabular-nums">{domains.length}</span>
  </div>
  <p class="text-sm text-[var(--ellmgate-text-secondary)]">{description}</p>
  <div class="flex gap-2">
    <input
      type="text"
      bind:value={draft}
      {placeholder}
      class="input-field flex-1"
      aria-labelledby="{id}-title"
      onkeydown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault()
          add()
        }
      }}
    />
    <button type="button" class="btn-secondary" onclick={add} disabled={draft.trim() === ""}>Add</button>
  </div>
  {#if domains.length > 0}
    <ul class="flex flex-wrap gap-2" aria-labelledby="{id}-title">
      {#each domains as domain (domain)}
        <li class="badge {tone === 'blocked' ? 'badge-red' : 'badge-green'} gap-1.5 font-mono">
          {domain}
          <button
            type="button"
            class="rounded-sm opacity-70 hover:opacity-100 focus-visible:opacity-100"
            aria-label="Remove {domain}"
            title="Remove {domain}"
            onclick={() => onchange(withoutDomain(domains, domain))}
          >
            <X class="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
          </button>
        </li>
      {/each}
    </ul>
  {:else}
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">{emptyText}</p>
  {/if}
</div>
