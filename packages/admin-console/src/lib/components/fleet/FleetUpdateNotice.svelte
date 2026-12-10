<script lang="ts">
  import { onMount } from "svelte"
  import { TriangleAlert, X } from "@lucide/svelte"
  import { page } from "$app/state"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { consolePageAllowed } from "#lib/console-page-access.ts"
  import {
    fleetNotice,
    fleetNoticeFingerprint,
    noticeHref,
    readFleetCompatibility,
    type FleetCompatibility,
    type FleetNoticeTarget,
  } from "#lib/fleet-compatibility-view.ts"

  const DISMISSED_KEY = "ellmgate.fleet-update-notice.dismissed"

  let {
    compatibility = undefined,
    onselect = undefined,
  }: {
    compatibility?: FleetCompatibility | null
    onselect?: (target: FleetNoticeTarget) => void
  } = $props()

  let fetched = $state<FleetCompatibility | null>(null)
  let dismissedFingerprint = $state<string | null>(null)

  const source = $derived(compatibility === undefined ? fetched : compatibility)
  const notice = $derived(source ? fleetNotice(source) : null)
  const fingerprint = $derived(source ? fleetNoticeFingerprint(source) : "")
  const visible = $derived(notice !== null && dismissedFingerprint !== fingerprint)

  function readDismissed(): string | null {
    try {
      return sessionStorage.getItem(DISMISSED_KEY)
    } catch {
      return null
    }
  }

  function dismiss(): void {
    dismissedFingerprint = fingerprint
    try {
      sessionStorage.setItem(DISMISSED_KEY, fingerprint)
    } catch {
      return
    }
  }

  onMount(async () => {
    dismissedFingerprint = readDismissed()
    if (compatibility !== undefined) return
    if (!consolePageAllowed("/agents", page.data.permissionFlags ?? {})) return
    try {
      const response = await consoleFetch("/api/v1/fleet-compatibility")
      fetched = response.ok ? readFleetCompatibility(await response.json()) : null
    } catch {
      fetched = null
    }
  })
</script>

{#if visible && notice}
  <div class="alert alert-warning" role="status" data-testid="fleet-update-notice">
    <TriangleAlert class="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
    <div class="min-w-0 flex-1">
      <p class="font-semibold">{notice.headline}</p>
      <ul class="mt-1 flex flex-wrap gap-x-6 gap-y-1">
        {#each notice.findings as finding (finding.key)}
          <li class="inline-flex flex-wrap items-baseline gap-x-2">
            <span>{finding.text}</span>
            {#if onselect}
              <button type="button" class="notice-link" onclick={() => onselect?.(finding.target)}>
                {finding.action}<span class="sr-only">: {finding.text}</span>
              </button>
            {:else}
              <a class="notice-link" href={noticeHref(finding.target)}>
                {finding.action}<span class="sr-only">: {finding.text}</span>
              </a>
            {/if}
          </li>
        {/each}
      </ul>
    </div>
    <button
      type="button"
      class="notice-dismiss"
      onclick={dismiss}
      aria-label="Hide this notice for this browser session"
      title="Hide for this session. It returns if something changes."
    >
      <X class="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
    </button>
  </div>
{/if}

<style>
  .notice-link {
    font-weight: 600;
    text-decoration: underline;
    text-underline-offset: 3px;
    text-decoration-thickness: 1px;
    color: inherit;
    border-radius: 0.25rem;
  }

  .notice-link:hover {
    text-decoration-thickness: 2px;
  }

  .notice-dismiss {
    display: inline-flex;
    height: 1.75rem;
    width: 1.75rem;
    flex-shrink: 0;
    align-items: center;
    justify-content: center;
    margin: -0.25rem -0.5rem -0.25rem 0;
    border-radius: 0.5rem;
    color: inherit;
    opacity: 0.8;
  }

  .notice-dismiss:hover {
    opacity: 1;
    background: color-mix(in srgb, currentColor 12%, transparent);
  }
</style>
