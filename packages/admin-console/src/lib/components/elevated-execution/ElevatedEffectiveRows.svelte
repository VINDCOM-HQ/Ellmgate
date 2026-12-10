<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { onMount } from "svelte"
  import Badge from "#lib/components/Badge.svelte"
  import type { Mode } from "#lib/components/elevated-execution/elevated-execution-view.ts"
  import {
    ELEVATED_EFFECTIVE_DESCRIPTION,
    ELEVATED_EFFECTIVE_FAILED,
    ELEVATED_EFFECTIVE_LABEL,
    elevatedEffectiveRow,
    type DecidingEntry,
    type ElevatedEffectiveState,
  } from "#lib/components/elevated-execution/elevated-effective-view.ts"

  let { userId, activationId }: { userId: string; activationId: string } = $props()

  let entries = $state<DecidingEntry[]>([])
  let outcome = $state<ElevatedEffectiveState>({ kind: "choose" })
  let request = 0

  const row = $derived(elevatedEffectiveRow(outcome, entries))

  onMount(async () => {
    try {
      const response = await consoleFetch("/api/v1/elevated-execution")
      if (!response.ok) return
      entries = ((await response.json()) as { data: DecidingEntry[] }).data
    } catch {
      entries = []
    }
  })

  async function check(person: string, device: string, ticket: number): Promise<void> {
    try {
      const query = new URLSearchParams({ userId: person, activationId: device })
      const response = await consoleFetch(`/api/v1/elevated-execution/effective?${query.toString()}`)
      const body = await response.json().catch(() => ({}))
      if (ticket !== request) return
      outcome = response.ok
        ? { kind: "result", ...(body as { data: { mode: Mode; decidedBy: string | null } }).data }
        : { kind: "failed", message: errorMessageOf(body, ELEVATED_EFFECTIVE_FAILED) }
    } catch {
      if (ticket === request) outcome = { kind: "failed", message: ELEVATED_EFFECTIVE_FAILED }
    }
  }

  $effect(() => {
    request += 1
    if (userId === "" || activationId === "") {
      outcome = { kind: "choose" }
      return
    }
    outcome = { kind: "loading" }
    void check(userId, activationId, request)
  })
</script>

<tbody data-testid="elevated-effective-section">
  <tr>
    <th colspan="3" scope="colgroup" class="text-left">Elevated execution</th>
  </tr>
  <tr data-effective-row="elevated_execution">
    <td class="text-sm text-[var(--ellmgate-text)]" title={ELEVATED_EFFECTIVE_DESCRIPTION}>{ELEVATED_EFFECTIVE_LABEL}</td>
    <td data-testid="elevated-effective-mode">
      {#if row.badge}
        <span class="whitespace-nowrap"><Badge variant={row.badge.variant}>{row.badge.label}</Badge></span>
      {:else}
        <span class="text-xs text-[var(--ellmgate-text-secondary)]">{row.result}</span>
      {/if}
    </td>
    <td class="text-xs text-[var(--ellmgate-text-secondary)]">
      <a href="/elevated-execution" class="hover:text-[var(--ellmgate-primary)] hover:underline">{row.decidedBy}</a>
    </td>
  </tr>
</tbody>
