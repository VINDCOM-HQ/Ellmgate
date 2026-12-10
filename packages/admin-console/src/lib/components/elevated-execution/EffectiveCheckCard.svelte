<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { Scale } from "@lucide/svelte"
  import Badge from "#lib/components/Badge.svelte"
  import {
    modeBadge,
    modeLabel,
    warningText,
    type EntryView,
    type Mode,
    type Targets,
  } from "#lib/components/elevated-execution/elevated-execution-view.ts"

  let { targets, entries }: { targets: Targets; entries: readonly EntryView[] } = $props()

  type Result = { readonly mode: Mode; readonly decidedBy: string | null; readonly warnings: readonly string[] }

  let userId = $state("")
  let activationId = $state("")
  let checking = $state(false)
  let result = $state<Result | null>(null)
  let failure = $state<string | null>(null)

  const deciding = $derived(result?.decidedBy ? entries.find((entry) => entry.id === result?.decidedBy) : undefined)

  async function check(): Promise<void> {
    if (userId === "" || activationId === "") return
    checking = true
    failure = null
    try {
      const query = new URLSearchParams({ userId, activationId })
      const response = await consoleFetch(`/api/v1/elevated-execution/effective?${query.toString()}`)
      const body = await response.json().catch(() => ({}))
      if (!response.ok) {
        result = null
        failure = errorMessageOf(body, "The effective result could not be checked.")
        return
      }
      result = (body as { data: Result }).data
    } catch {
      result = null
      failure = "The effective result could not be checked."
    } finally {
      checking = false
    }
  }
</script>

<section class="card space-y-3 p-4" data-testid="elevated-effective-check">
  <div class="flex items-center gap-2">
    <Scale class="h-4 w-4 text-[var(--ellmgate-text-secondary)]" strokeWidth={1.75} />
    <h2 class="text-sm font-semibold text-[var(--ellmgate-text)]">Effective result</h2>
  </div>
  <p class="text-sm text-[var(--ellmgate-text-secondary)]">
    Pick a person and an enrolled device to see what the engine on that device receives when the person signs in.
  </p>
  <div class="flex flex-wrap items-end gap-3">
    <label class="flex flex-col gap-1 text-sm">
      <span class="font-medium text-[var(--ellmgate-text)]">Person</span>
      <select class="select-field w-64" bind:value={userId} data-testid="elevated-effective-user">
        <option value="">Choose a person</option>
        {#each targets.users as user (user.id)}
          <option value={user.id}>{user.displayName}</option>
        {/each}
      </select>
    </label>
    <label class="flex flex-col gap-1 text-sm">
      <span class="font-medium text-[var(--ellmgate-text)]">Device</span>
      <select class="select-field w-64" bind:value={activationId} data-testid="elevated-effective-device">
        <option value="">Choose a device</option>
        {#each targets.devices as device (device.id)}
          <option value={device.id}>{device.hostname ?? device.id.slice(0, 8)}</option>
        {/each}
      </select>
    </label>
    <button class="btn-secondary" disabled={checking || userId === "" || activationId === ""} onclick={check}>
      {checking ? "Checking..." : "Check"}
    </button>
  </div>

  {#if failure}
    <p class="text-sm text-[var(--ellmgate-error)]">{failure}</p>
  {:else if result}
    <div class="space-y-2 rounded-lg border border-[var(--ellmgate-border)] p-3" data-testid="elevated-effective-result">
      <div class="flex flex-wrap items-center gap-2 text-sm">
        <span class="text-[var(--ellmgate-text-secondary)]">Result:</span>
        <Badge variant={modeBadge(result.mode)}>{modeLabel(result.mode)}</Badge>
        <span class="text-[var(--ellmgate-text-secondary)]">
          {#if deciding}
            decided by the entry {deciding.note ? `"${deciding.note}"` : deciding.id.slice(0, 8)}
          {:else}
            no entry matches, the default applies
          {/if}
        </span>
      </div>
      {#if result.warnings.length > 0}
        <ul class="list-disc space-y-1 pl-5 text-xs text-[var(--ellmgate-text-secondary)]">
          {#each result.warnings.filter((code) => code !== "decided_by_default") as code (code)}
            <li>{warningText(code)}</li>
          {/each}
        </ul>
      {/if}
    </div>
  {/if}
</section>
