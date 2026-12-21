<script lang="ts">
  import { Info } from "@lucide/svelte"

  let {
    name,
    busy = false,
    onkeep,
    ondelete,
  }: {
    name: string
    busy?: boolean
    onkeep: (newName: string) => void
    ondelete: () => void
  } = $props()

  let renaming = $state(false)
  let newName = $state("")
  const valid = $derived(/^[a-z0-9][a-z0-9-]*$/.test(newName) && newName.length <= 128 && newName !== name)

  function startRename() {
    newName = `${name}-custom`
    renaming = true
  }
</script>

<section class="alert alert-info" aria-labelledby="former-built-in-title" data-testid="former-built-in-notice">
  <Info class="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
  <div class="min-w-0 space-y-3">
    <div class="space-y-1">
      <h2 id="former-built-in-title" class="font-semibold">Former built-in agent</h2>
      <p>
        <span class="font-mono">{name}</span> used to be set up by the console. It now ships with the engine as a built-in agent that
        cannot be edited, and the engine runs the built-in under this name: this copy's prompt is not used. The copy was kept because
        it had been changed, and it counts as a custom persona. Delete it, or keep it as a custom persona under a new name so its
        prompt is used again and it can carry its own harness.
      </p>
    </div>
    {#if renaming}
      <form class="flex flex-wrap items-end gap-2" onsubmit={(event) => { event.preventDefault(); if (valid) onkeep(newName) }}>
        <div>
          <label for="former-built-in-name" class="block text-xs font-medium">New name</label>
          <input id="former-built-in-name" class="input-field font-mono" spellcheck="false" bind:value={newName} aria-invalid={!valid} aria-describedby="former-built-in-name-hint" />
        </div>
        <button type="submit" class="btn-secondary" disabled={!valid || busy}>Keep as custom</button>
        <button type="button" class="btn-ghost" disabled={busy} onclick={() => { renaming = false }}>Cancel</button>
        <p id="former-built-in-name-hint" class="w-full text-xs" role="status">{valid ? "" : `Use lowercase letters, digits and hyphens, and a name other than ${name}.`}</p>
      </form>
    {:else}
      <div class="flex flex-wrap gap-2">
        <button type="button" class="btn-secondary" disabled={busy} onclick={startRename}>Keep as custom</button>
        <button type="button" class="btn-ghost-destructive" disabled={busy} onclick={ondelete}>Delete this copy</button>
      </div>
    {/if}
  </div>
</section>
