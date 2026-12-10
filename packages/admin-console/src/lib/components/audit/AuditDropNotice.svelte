<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import { TriangleAlert } from "@lucide/svelte"
  import { isFeatureLicensed, toFeatureAccess } from "#lib/license-feature-ui.ts"
  import {
    droppedByReason,
    droppedHeadline,
    droppedWindowText,
    hasGatewayDrops,
    readGatewayDropped,
    type GatewayDropped,
  } from "#lib/components/audit/audit-notices-view.ts"

  let notice = $state<GatewayDropped | null>(null)
  const reasons = $derived(notice ? droppedByReason(notice) : [])
  const windowText = $derived(notice ? droppedWindowText(notice) : null)
  const gatewayOpsLicensed = $derived(
    isFeatureLicensed(toFeatureAccess(page.data.licenseFeatureAccess?.gatewayRequestLog, "needs_enterprise")),
  )

  onMount(async () => {
    try {
      const response = await consoleFetch("/api/v1/audit-trail/notices")
      if (response.ok) notice = readGatewayDropped(await response.json())
    } catch {
      notice = null
    }
  })
</script>

{#if hasGatewayDrops(notice)}
  <div class="alert-warning rounded-xl border px-4 py-3" role="status" data-testid="gateway-audit-dropped-notice">
    <div class="flex items-start gap-3">
      <TriangleAlert class="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.75} />
      <div class="space-y-2 text-sm">
        <p class="font-medium">{droppedHeadline(notice)}</p>
        {#if windowText}
          <p class="text-xs">{windowText}</p>
        {/if}
        {#if reasons.length > 0}
          <ul class="space-y-1">
            {#each reasons as entry (entry.reason)}
              <li>
                <span class="font-medium">{entry.label}: {entry.dropped.toLocaleString("en-AU")}</span>
                {#if entry.kinds}
                  <span class="text-xs">({entry.kinds})</span>
                {/if}
                {#if entry.explanation}
                  <span class="block text-xs">{entry.explanation}</span>
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
        <p class="text-xs">
          These events are not in the audit log. Check the gateway's audit outbox and its connection to the console.
          {#if gatewayOpsLicensed}
            <a class="font-medium underline underline-offset-2" href="/gateway-ops">Open Gateway Ops</a>
          {/if}
        </p>
      </div>
    </div>
  </div>
{/if}
