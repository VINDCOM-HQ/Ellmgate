<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import LicenseFeatureGate from "#lib/components/LicenseFeatureGate.svelte"
  import Toggle from "#lib/components/Toggle.svelte"
  import { isFeatureLicensed, toFeatureAccess } from "#lib/license-feature-ui.ts"
  import {
    EMPTY_FEED_FORM,
    REFRESH_OPTIONS,
    activeSummary,
    canSubmitFeed,
    feedFormFrom,
    feedRequestBody,
    formatLabel,
    pendingSummary,
    refreshLabel,
    shortHash,
    statusBadge,
    statusLabel,
    type ActiveThreatPack,
    type ThreatFeedForm,
    type ThreatFeedItem,
    threatFeedAccess,
    threatFeedErrorText,
  } from "#lib/components/web-access/threat-feed-view.ts"

  const access = $derived(toFeatureAccess(page.data.licenseFeatureAccess?.webThreatFeeds, "needs_enterprise"))
  const licensed = $derived(isFeatureLicensed(access))
  const feedAccess = $derived(threatFeedAccess(licensed, page.data.permissionFlags))

  let feeds = $state<ThreatFeedItem[]>([])
  let activePack = $state<ActiveThreatPack | null>(null)
  let loading = $state(true)
  let busyId = $state<string | null>(null)
  let editingId = $state<string | null>(null)
  let formOpen = $state(false)
  let form = $state<ThreatFeedForm>({ ...EMPTY_FEED_FORM })
  let saving = $state(false)
  let confirmDeleteId = $state<string | null>(null)

  async function errorMessage(response: Response, fallback: string): Promise<string> {
    const body = await response.json().catch(() => null)
    return errorMessageOf(body, fallback)
  }

  async function load() {
    try {
      const response = await consoleFetch("/api/v1/web-search/threat-feeds")
      if (response.ok) {
        const body = await response.json()
        feeds = body.data?.feeds ?? []
        activePack = body.data?.activePack ?? null
      }
    } catch {
      addToast("Threat feeds could not be loaded.", "error")
    } finally {
      loading = false
    }
  }

  onMount(() => {
    if (feedAccess.view) load()
    else loading = false
  })

  function openNew() {
    editingId = null
    form = { ...EMPTY_FEED_FORM }
    formOpen = true
  }

  function openEdit(feed: ThreatFeedItem) {
    editingId = feed.id
    form = feedFormFrom(feed)
    formOpen = true
  }

  async function save() {
    saving = true
    try {
      const response = await consoleFetch(
        editingId ? `/api/v1/web-search/threat-feeds/${editingId}` : "/api/v1/web-search/threat-feeds",
        {
          method: editingId ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(feedRequestBody(form)),
        },
      )
      if (!response.ok) {
        addToast(await errorMessage(response, "The feed could not be saved."), "error")
        return
      }
      formOpen = false
      addToast(editingId ? "Feed updated." : "Feed added. Select Fetch now to download it.")
      await load()
    } finally {
      saving = false
    }
  }

  async function action(feed: ThreatFeedItem, path: "fetches" | "activation") {
    busyId = feed.id
    try {
      const response = await consoleFetch(`/api/v1/web-search/threat-feeds/${feed.id}/${path}`, { method: "POST" })
      if (!response.ok) {
        addToast(await errorMessage(response, "The request failed."), "error")
      } else if (path === "activation") {
        addToast(`${feed.name} is now active.`)
      } else {
        const body = await response.json()
        const status = body.data?.status
        addToast(
          status === "unchanged"
            ? "The feed has not changed."
            : body.data?.activated
              ? "Fetched and activated."
              : "Fetched. Review the counts, then select Activate.",
        )
      }
      await load()
    } finally {
      busyId = null
    }
  }

  async function setEnabled(feed: ThreatFeedItem, enabled: boolean) {
    busyId = feed.id
    try {
      const response = await consoleFetch(`/api/v1/web-search/threat-feeds/${feed.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      })
      if (!response.ok) addToast(await errorMessage(response, "The feed could not be updated."), "error")
      await load()
    } finally {
      busyId = null
    }
  }

  async function remove(feed: ThreatFeedItem) {
    busyId = feed.id
    try {
      const response = await consoleFetch(`/api/v1/web-search/threat-feeds/${feed.id}`, { method: "DELETE" })
      if (!response.ok) addToast(await errorMessage(response, "The feed could not be deleted."), "error")
      else addToast(`${feed.name} deleted.`)
      confirmDeleteId = null
      await load()
    } finally {
      busyId = null
    }
  }
</script>

<div class="card p-6 space-y-4" data-testid="threat-feeds">
  <div class="flex flex-wrap items-start justify-between gap-4">
    <div>
      <div class="flex items-center gap-2">
        <h2 class="text-lg font-medium text-[var(--ellmgate-text)]">Threat feeds</h2>
        <span class="badge badge-cyan">Enterprise</span>
      </div>
      <p class="mt-0.5 text-sm text-[var(--ellmgate-text-secondary)]">
        Import live threat intelligence lists to block malware and phishing domains between Ellmgate releases. Each
        download is checked and held for your review: nothing changes until you select Activate, unless you switch on
        automatic activation for that feed. Domain names from feeds are never shown here, only counts. Business
        services on the safety net cannot be blocked by a feed.
      </p>
    </div>
    {#if feedAccess.manage && !formOpen}
      <button class="btn-secondary" onclick={openNew}>Add feed</button>
    {/if}
  </div>

  {#if !licensed}
    <LicenseFeatureGate {access} featureLabel="Web threat feeds" compact />
  {:else if loading}
    <p class="text-sm text-[var(--ellmgate-text-secondary)]">Loading threat feeds...</p>
  {:else}
    <p class="text-sm text-[var(--ellmgate-text)]" data-testid="threat-feed-active">
      {activeSummary(activePack, feeds)}
      {#if activePack}
        <span class="font-mono text-xs text-[var(--ellmgate-text-secondary)]">sha256 {shortHash(activePack.sha256)}</span>
      {/if}
    </p>

    {#if formOpen}
      <form
        class="space-y-3 rounded-lg border border-[var(--ellmgate-border)] p-4"
        onsubmit={(event) => {
          event.preventDefault()
          save()
        }}
      >
        <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
          <label class="space-y-1 text-sm">
            <span class="text-[var(--ellmgate-text)]">Name</span>
            <input class="input-field w-full" bind:value={form.name} maxlength="120" placeholder="Phishing domains" />
          </label>
          <label class="space-y-1 text-sm">
            <span class="text-[var(--ellmgate-text)]">Feed address (https only)</span>
            <input
              class="input-field w-full font-mono"
              bind:value={form.url}
              maxlength="2048"
              placeholder="https://feeds.example/domains.txt"
            />
          </label>
          <label class="space-y-1 text-sm">
            <span class="text-[var(--ellmgate-text)]">Format</span>
            <select class="select-field w-full" bind:value={form.format}>
              <option value="domains">Domain list (one domain per line)</option>
              <option value="hosts">Hosts file (0.0.0.0 or 127.0.0.1 lines)</option>
            </select>
          </label>
          <label class="space-y-1 text-sm">
            <span class="text-[var(--ellmgate-text)]">Check for updates</span>
            <select class="select-field w-full" bind:value={form.refreshMinutes}>
              {#each REFRESH_OPTIONS as option (option.minutes)}
                <option value={option.minutes}>{option.label}</option>
              {/each}
            </select>
          </label>
        </div>
        <div class="flex items-start justify-between gap-4">
          <div>
            <div class="text-sm font-medium text-[var(--ellmgate-text)]">Activate updates automatically</div>
            <p class="text-xs text-[var(--ellmgate-text-secondary)]">
              Off by default. When on, each download is used straight away without review.
            </p>
          </div>
          <Toggle
            checked={form.autoActivate}
            label="Activate updates automatically"
            onchange={(checked) => {
              form = { ...form, autoActivate: checked }
            }}
          />
        </div>
        <div class="flex justify-end gap-2">
          <button type="button" class="btn-ghost" onclick={() => (formOpen = false)}>Cancel</button>
          <button type="submit" class="btn-secondary" disabled={saving || !canSubmitFeed(form)}>
            {saving ? "Saving..." : editingId ? "Save feed" : "Add feed"}
          </button>
        </div>
      </form>
    {/if}

    {#if feeds.length === 0 && !formOpen}
      <p class="text-sm text-[var(--ellmgate-text-secondary)]">No threat feeds yet.</p>
    {/if}

    <div class="space-y-3">
      {#each feeds as feed (feed.id)}
        <div class="space-y-2 rounded-lg border border-[var(--ellmgate-border)] p-4" data-testid="threat-feed-row">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-sm font-medium text-[var(--ellmgate-text)]">{feed.name}</span>
              <span class="badge {statusBadge(feed.lastStatus)}">{statusLabel(feed.lastStatus)}</span>
              {#if !feed.enabled}
                <span class="badge badge-gray">Disabled</span>
              {/if}
              {#if feed.autoActivate}
                <span class="badge badge-amber">Activates automatically</span>
              {/if}
            </div>
            <Toggle
              checked={feed.enabled}
              label="Use this feed"
              disabled={!feedAccess.manage}
              onchange={(checked) => setEnabled(feed, checked)}
            />
          </div>
          <div class="truncate font-mono text-xs text-[var(--ellmgate-text-secondary)]" title={feed.url}>{feed.url}</div>
          <div class="text-xs text-[var(--ellmgate-text-secondary)]">
            {formatLabel(feed.format)} · {refreshLabel(feed.refreshMinutes)}
            {#if feed.lastFetchedAt}
              · last checked {new Date(feed.lastFetchedAt).toLocaleString("en-AU")}
            {/if}
            {#if feed.active}
              · active: {feed.active.entryCount.toLocaleString("en-AU")} domains
            {/if}
          </div>
          {#if feed.lastErrorCode}
            <div class="alert-error rounded-lg border px-3 py-2 text-xs">{threatFeedErrorText(feed.lastErrorCode)}</div>
          {/if}
          {#if feed.pending}
            <div class="alert-warning rounded-lg border px-3 py-2 text-xs">{pendingSummary(feed)}</div>
          {/if}
          {#if feedAccess.manage}
          <div class="flex flex-wrap justify-end gap-1">
            <button class="btn-ghost" disabled={busyId === feed.id} onclick={() => action(feed, "fetches")}>
              {busyId === feed.id ? "Working..." : "Fetch now"}
            </button>
            {#if feed.pending}
              <button class="btn-secondary" disabled={busyId === feed.id} onclick={() => action(feed, "activation")}>
                Activate
              </button>
            {/if}
            <button class="btn-ghost" onclick={() => openEdit(feed)}>Edit</button>
            {#if confirmDeleteId === feed.id}
              <button class="btn-ghost" onclick={() => (confirmDeleteId = null)}>Keep</button>
              <button class="btn-destructive" disabled={busyId === feed.id} onclick={() => remove(feed)}>
                Confirm delete
              </button>
            {:else}
              <button class="btn-ghost-destructive" onclick={() => (confirmDeleteId = feed.id)}>Delete</button>
            {/if}
          </div>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
</div>
