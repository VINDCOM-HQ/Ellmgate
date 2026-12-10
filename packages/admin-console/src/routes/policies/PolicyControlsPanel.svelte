<script lang="ts">
  import type { PolicyCapabilities } from "@vindcom/platform-core/schemas/policy-capabilities"
  import {
    addableControls,
    redundancyNotices,
    withControl,
    withParam,
    withoutControl,
  } from "#lib/policy-controls/controls-view.ts"
  import { controlOptionTitle, gatewayControlsNote } from "#lib/policy-controls/surface-view.ts"
  import PolicyControlCard from "./PolicyControlCard.svelte"

  type StoredControl = PolicyCapabilities.PolicyControl

  let {
    controls,
    onchange,
  }: {
    controls: readonly StoredControl[]
    onchange: (controls: StoredControl[]) => void
  } = $props()

  const groups = $derived(addableControls(controls))
  const notices = $derived(redundancyNotices(controls))

  function add(event: Event & { currentTarget: HTMLSelectElement }) {
    const id = event.currentTarget.value
    event.currentTarget.value = ""
    if (id) onchange(withControl(controls, id))
  }
</script>

<section class="space-y-3" aria-labelledby="organisation-controls-heading">
  <div class="flex flex-wrap items-end justify-between gap-3">
    <div class="min-w-0">
      <h3 id="organisation-controls-heading" class="text-sm font-semibold text-[var(--ellmgate-text)]">Organisation controls</h3>
      <p class="mt-0.5 max-w-2xl text-xs text-[var(--ellmgate-text-secondary)]">
        Named, versioned controls that Ellmgate maintains. Each one covers every tool, shell, language and script, and refuses what it cannot check. When several policies apply, the strictest control wins. Controls never turn the OS sandbox on.
      </p>
      <p class="mt-1 max-w-2xl text-xs text-[var(--ellmgate-text-secondary)]" data-scope-note>{gatewayControlsNote()}</p>
    </div>
    {#if groups.length > 0}
      <label class="flex items-center gap-2">
        <span class="sr-only">Add control</span>
        <select class="select-field min-w-[14rem]" aria-label="Add control" onchange={add}>
          <option value="">Add control…</option>
          {#each groups as group (group.id)}
            <optgroup label={group.label}>
              {#each group.options as option (option.id)}
                <option value={option.id} title={controlOptionTitle(option)}>{option.label}</option>
              {/each}
            </optgroup>
          {/each}
        </select>
      </label>
    {/if}
  </div>

  {#each notices as notice (notice)}
    <div class="alert alert-warning text-xs" role="status">{notice}</div>
  {/each}

  {#if controls.length === 0}
    <div class="rounded-lg border border-dashed border-[var(--ellmgate-border)] p-5 text-center">
      <p class="text-sm text-[var(--ellmgate-text-secondary)]">No organisation controls on this policy.</p>
      <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">Add one to block a kind of action in every tool and shell.</p>
    </div>
  {:else}
    <div class="space-y-3">
      {#each controls as control (control.id)}
        <PolicyControlCard
          {control}
          onremove={() => onchange(withoutControl(controls, control.id))}
          onparam={(name, value) => onchange(withParam(controls, control.id, name, value))}
        />
      {/each}
    </div>
  {/if}
</section>
