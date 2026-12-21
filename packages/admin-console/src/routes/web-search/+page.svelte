<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import PanelSkeleton from "#lib/components/PanelSkeleton.svelte"
  import WebAccessActivity from "#lib/components/web-access/WebAccessActivity.svelte"
  import SearchIndexHealthCard from "#lib/components/web-access/SearchIndexHealthCard.svelte"
  import SearchServiceStatus from "#lib/components/web-access/SearchServiceStatus.svelte"
  import TestDomainCard from "#lib/components/web-access/TestDomainCard.svelte"
  import ThreatFeedsCard from "#lib/components/web-access/ThreatFeedsCard.svelte"
  import WebSearchRulesSection from "#lib/components/web-access/WebSearchRulesSection.svelte"
  import WebSearchDomainsSection from "#lib/components/web-access/WebSearchDomainsSection.svelte"
  import WebSearchPrivacySection from "#lib/components/web-access/WebSearchPrivacySection.svelte"
  import WebSearchHelpSheet from "#lib/components/web-access/WebSearchHelpSheet.svelte"
  import { withAllowedDomain } from "#lib/components/web-access/web-category-view.ts"
  import { fetchSearchServiceHealth, type SearchHealth } from "#lib/components/web-access/search-service-status.ts"
  import {
    POLICY_SECTION_IDS,
    READ_ONLY_NOTE,
    savedPolicyState,
    sectionFromHash,
    webSearchPageAccess,
    webSearchSections,
    type WebSearchSectionId,
  } from "#lib/components/web-access/web-search-sections.ts"
  import {
    buildPolicyUpdate,
    DEFAULT_POLICY_FORM,
    policyFormFromReply,
    policySaveFailureMessage,
    policyWriteHeaders,
    type WebSearchPolicyForm,
  } from "#lib/components/web-access/web-search-policy-form.ts"
  import {
    isPolicyDirty,
    UNSAVED_POLICY_PROMPT,
    withSavedAllowedDomains,
  } from "#lib/components/web-access/web-search-policy-dirty.ts"
  import { onMount } from "svelte"
  import { beforeNavigate, goto } from "$app/navigation"
  import { page } from "$app/state"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { CircleHelp } from "@lucide/svelte"

  let config: WebSearchPolicyForm = $state.raw(DEFAULT_POLICY_FORM)
  let baseline: WebSearchPolicyForm = $state.raw(DEFAULT_POLICY_FORM)
  let policyEtag = $state<string | null>(null)
  let loading = $state(true)
  let loadFailed = $state(false)
  let saving = $state(false)
  let showHelp = $state(false)
  let health: SearchHealth | null = $state.raw(null)
  let healthLoading = $state(false)
  let section: WebSearchSectionId = $state("rules")

  const access = $derived(webSearchPageAccess(page.data))
  const sections = $derived(webSearchSections(access))
  const dirty = $derived(isPolicyDirty(config, baseline))
  const onPolicySection = $derived(POLICY_SECTION_IDS.has(section))
  const savedState = $derived(savedPolicyState(baseline))
  const sectionLabel = $derived(sections.find((item) => item.id === section)?.label ?? "")

  function applySavedConfig(saved: WebSearchPolicyForm) {
    config = saved
    baseline = saved
  }

  function syncSectionFromAddress() {
    section = sectionFromHash(window.location.hash, sections)
  }

  function showSection(id: WebSearchSectionId) {
    section = id
    void goto(`#${id}`, { replace: true, shallow: true, state: page.state })
  }

  beforeNavigate((navigation) => {
    if (navigation.to?.url.pathname === page.url.pathname && !navigation.willUnload) return
    if (!dirty) return
    if (navigation.type === "leave") {
      navigation.cancel()
      return
    }
    if (!window.confirm(UNSAVED_POLICY_PROMPT)) navigation.cancel()
  })

  async function loadHealth() {
    if (!access.canSeeSearchService) return
    healthLoading = true
    try {
      health = await fetchSearchServiceHealth()
    } finally {
      healthLoading = false
    }
  }

  async function loadPolicy() {
    try {
      const response = await consoleFetch("/api/v1/web-search")
      const saved = response.ok ? policyFormFromReply(await response.json().catch(() => null)) : null
      if (!saved) {
        loadFailed = true
        return
      }
      applySavedConfig(saved)
      policyEtag = response.headers.get("ETag")
    } catch {
      loadFailed = true
      addToast("Failed to load web search policy.", "error")
    } finally {
      loading = false
    }
  }

  onMount(() => {
    syncSectionFromAddress()
    void loadHealth()
    void loadPolicy()
  })

  async function handleSave() {
    if (!access.canSave || saving) return
    saving = true
    try {
      const response = await consoleFetch("/api/v1/web-search", {
        method: "PATCH",
        headers: policyWriteHeaders(policyEtag),
        body: JSON.stringify(buildPolicyUpdate(config)),
      })
      const body = await response.json().catch(() => null)
      const saved = response.ok ? policyFormFromReply(body) : null
      if (saved) {
        applySavedConfig(saved)
        policyEtag = response.headers.get("ETag")
        addToast("Web search policy saved successfully.")
      } else {
        addToast(policySaveFailureMessage(response.status, body, "Failed to save policy."), "error")
      }
    } catch {
      addToast("Failed to save web search policy.", "error")
    } finally {
      saving = false
    }
  }
</script>

<svelte:window onhashchange={syncSectionFromAddress} />

<svelte:head>
  <title>Web Search Policy - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="w-full space-y-6 pb-6">
  <header class="flex flex-wrap items-start justify-between gap-4">
    <div class="min-w-0 space-y-1.5">
      <div class="flex flex-wrap items-center gap-2">
        <h1 class="text-2xl font-semibold text-[var(--ellmgate-text)]">Web Search Policy</h1>
        {#if !loading && !loadFailed}
          <span class="badge {savedState.tone}" title="Saved policy">{savedState.label}</span>
          {#if baseline.enabled}
            <span class="badge badge-gray" title="Saved filtering mode">{baseline.mode === "allowlist" ? "Allowlist" : "Blocklist"}</span>
          {/if}
        {/if}
      </div>
      <p class="max-w-3xl text-sm text-[var(--ellmgate-text-secondary)]">Choose which websites agents can reach when they search, fetch pages or run commands.</p>
    </div>
    <div class="flex items-center gap-3">
      {#if dirty}<span role="status" class="badge badge-amber" data-testid="unsaved-changes-notice">Unsaved changes</span>{/if}
      <button class="icon-btn" onclick={() => { showHelp = true }} aria-label="How to set up web search" title="How to set up web search">
        <CircleHelp class="h-4 w-4" />
      </button>
    </div>
  </header>

  {#if access.canSeeSearchService}
    <SearchServiceStatus
      {health}
      loading={healthLoading}
      onrefresh={loadHealth}
      ondetails={() => showSection("search-service")}
    />
  {/if}

  {#if loading}
    <PanelSkeleton />
  {:else if loadFailed}
    <div role="alert" class="card space-y-4 p-6">
      <p>The web search policy could not be loaded. Retry before making changes.</p>
      <button class="btn-secondary" onclick={() => { loading = true; loadFailed = false; void loadPolicy() }}>Retry</button>
    </div>
  {:else}
    <div class="grid items-start gap-8 lg:grid-cols-[13rem_minmax(0,1fr)] animate-fade-in">
      <nav aria-label="Web search sections" class="section-nav">
        {#each sections as item (item.id)}
          <button
            type="button"
            class="section-nav-item"
            aria-current={section === item.id ? "page" : undefined}
            onclick={() => showSection(item.id)}
          >{item.label}</button>
        {/each}
      </nav>

      <div class="min-w-0 space-y-6">
        <fieldset disabled={saving || !access.canSave} class="min-w-0 space-y-6" hidden={!onPolicySection}>
          <legend class="sr-only">Web search policy settings</legend>
          <h2 class="text-lg font-semibold text-[var(--ellmgate-text)]">{sectionLabel}</h2>
          {#if !access.canSave}
            <p class="text-xs text-[var(--ellmgate-text-secondary)]" role="status">{READ_ONLY_NOTE}</p>
          {/if}
          <div hidden={section !== "rules"}>
            <WebSearchRulesSection {config} onchange={(next) => { config = next }} />
          </div>
          <div hidden={section !== "domains"}>
            <WebSearchDomainsSection {config} onchange={(next) => { config = next }} />
          </div>
          <div hidden={section !== "privacy"}>
            <WebSearchPrivacySection {config} onchange={(next) => { config = next }} />
          </div>
        </fieldset>

        {#if access.canTestDomains}
          <div hidden={section !== "test"}>
            <TestDomainCard
              allowedDomains={config.allowedDomains}
              savedAllowedDomains={baseline.allowedDomains}
              {policyEtag}
              onallowed={(saved) => {
                config = { ...config, allowedDomains: withAllowedDomain(config.allowedDomains, saved.host) }
                baseline = withSavedAllowedDomains(baseline, saved.allowedDomains)
                policyEtag = saved.etag
              }}
            />
          </div>
        {/if}

        {#if access.threatFeeds}
          <div hidden={section !== "threat-feeds"}>
            <ThreatFeedsCard />
          </div>
        {/if}

        {#if access.canSeeSearchService}
          <div hidden={section !== "search-service"}>
            <SearchIndexHealthCard {health} loading={healthLoading} onrefresh={loadHealth} />
          </div>
        {/if}

        {#if access.canSeeActivity}
          <div hidden={section !== "activity"}>
            <WebAccessActivity />
          </div>
        {/if}
      </div>
    </div>

    {#if access.canSave && onPolicySection}
      <div class="flex flex-wrap items-center justify-end gap-3 border-t border-[var(--border)] pt-6">
        {#if dirty}
          <span class="text-sm text-[var(--ellmgate-text-secondary)]" role="status">Unsaved changes — Save to apply</span>
        {/if}
        <button class="btn-primary" onclick={handleSave} disabled={saving}>
          {saving ? "Saving…" : "Save Policy"}
        </button>
      </div>
    {/if}
  {/if}
</div>

<WebSearchHelpSheet bind:open={showHelp} threatFeeds={access.threatFeeds} />
