<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import PanelSkeleton from "#lib/components/PanelSkeleton.svelte"
  import Sheet from "#lib/components/Sheet.svelte"
  import Toggle from "#lib/components/Toggle.svelte"
  import WebAccessActivity from "#lib/components/web-access/WebAccessActivity.svelte"
  import SearchIndexHealthCard from "#lib/components/web-access/SearchIndexHealthCard.svelte"
  import WebCategoriesCard from "#lib/components/web-access/WebCategoriesCard.svelte"
  import TestDomainCard from "#lib/components/web-access/TestDomainCard.svelte"
  import ThreatFeedsCard from "#lib/components/web-access/ThreatFeedsCard.svelte"
  import { CATEGORIES } from "@ellmgate-ai/web-categories"
  import { withAllowedDomain } from "#lib/components/web-access/web-category-view.ts"
  import {
    buildPolicyUpdate,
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
  import { beforeNavigate } from "$app/navigation"
  import { page } from "$app/state"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { X, CircleHelp } from "@lucide/svelte"

  interface WebSearchConfig {
    mode: "blocklist" | "allowlist"
    blockedDomains: string[]
    blockedCategories: string[]
    allowedDomains: string[]
    enabled: boolean
    enforcement: "enforce" | "observe"
    recordSearchTerms: boolean
    allowLocalServices: boolean
  }

  const DEFAULT_CONFIG: WebSearchConfig = {
    mode: "blocklist",
    blockedDomains: [],
    blockedCategories: [],
    allowedDomains: [],
    enabled: true,
    enforcement: "enforce",
    recordSearchTerms: false,
    allowLocalServices: true,
  }

  let config: WebSearchConfig = $state({ ...DEFAULT_CONFIG })
  let baseline: WebSearchPolicyForm = $state.raw({ ...DEFAULT_CONFIG })
  let policyEtag = $state<string | null>(null)
  let loading = $state(true)
  let saving = $state(false)
  let newBlockedDomain = $state("")
  let newAllowedDomain = $state("")
  let showHelp = $state(false)
  const isAdmin = $derived(page.data.permissionFlags?.manage_ai === true)
  const dirty = $derived(isPolicyDirty(config, baseline))

  function toConfig(data: WebSearchConfig): WebSearchConfig {
    return { ...data, allowLocalServices: data.allowLocalServices !== false }
  }

  function applySavedConfig(data: WebSearchConfig) {
    const saved = toConfig(data)
    config = saved
    baseline = { ...saved }
  }

  beforeNavigate((navigation) => {
    if (!dirty) return
    if (navigation.type === "leave") {
      navigation.cancel()
      return
    }
    if (!window.confirm(UNSAVED_POLICY_PROMPT)) navigation.cancel()
  })

  onMount(async () => {
    try {
      const response = await consoleFetch("/api/v1/web-search")
      if (response.ok) {
        const data = await response.json()
        if (data.data) {
          applySavedConfig(data.data)
          policyEtag = response.headers.get("ETag")
        }
      }
    } catch {
      addToast("Failed to load web search policy.", "error")
    } finally {
      loading = false
    }
  })

  function addBlockedDomain() {
    const domain = newBlockedDomain.trim().toLowerCase()
    if (!domain || config.blockedDomains.includes(domain)) return
    config = { ...config, blockedDomains: [...config.blockedDomains, domain] }
    newBlockedDomain = ""
  }

  function removeBlockedDomain(domain: string) {
    config = { ...config, blockedDomains: config.blockedDomains.filter((d) => d !== domain) }
  }

  function addAllowedDomain() {
    const domain = newAllowedDomain.trim().toLowerCase()
    if (!domain || config.allowedDomains.includes(domain)) return
    config = { ...config, allowedDomains: [...config.allowedDomains, domain] }
    newAllowedDomain = ""
  }

  function removeAllowedDomain(domain: string) {
    config = { ...config, allowedDomains: config.allowedDomains.filter((d) => d !== domain) }
  }

  async function handleSave() {
    saving = true
    try {
      const response = await consoleFetch("/api/v1/web-search", {
        method: "PATCH",
        headers: policyWriteHeaders(policyEtag),
        body: JSON.stringify(buildPolicyUpdate(config)),
      })
      if (response.ok) {
        const data = await response.json()
        applySavedConfig(data.data)
        policyEtag = response.headers.get("ETag")
        addToast("Web search policy saved successfully.")
      } else {
        const errorData = await response.json().catch(() => null)
        addToast(policySaveFailureMessage(response.status, errorData, "Failed to save policy."), "error")
      }
    } catch {
      addToast("Failed to save web search policy.", "error")
    } finally {
      saving = false
    }
  }
</script>

<svelte:head>
  <title>Web Search Policy - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <div class="flex items-start justify-between gap-4">
    <div>
      <h1 class="text-2xl font-semibold text-[var(--ellmgate-text)]">Web Search Policy</h1>
      <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">Control which websites and domains AI agents can access via web search and fetch operations.</p>
    </div>
    <button class="icon-btn order-last" onclick={() => { showHelp = true }} aria-label="Help" title="How to configure web search policy">
      <CircleHelp class="h-4 w-4" />
    </button>
  </div>

  {#if loading}
    <PanelSkeleton />
  {:else}
    {#if dirty}
      <div class="alert alert-warning" role="status" data-testid="unsaved-changes-notice">
        <span><span class="font-medium">Unsaved changes — Save to apply.</span> Your edits on this page are not enforced until you press Save Policy.</span>
      </div>
    {/if}

    <div class="card p-6">
      <div class="flex items-center justify-between">
        <div>
          <h2 class="text-lg font-medium text-[var(--ellmgate-text)]">Enable Web Search Policy</h2>
          <p class="text-sm text-[var(--ellmgate-text-secondary)] mt-0.5">When enabled, web search and fetch operations are filtered according to the rules below.</p>
        </div>
        <button
          class="toggle {config.enabled ? 'toggle-on' : 'bg-slate-200 dark:bg-slate-700'}"
          aria-label="Toggle web search policy"
          onclick={() => { config = { ...config, enabled: !config.enabled } }}
        >
          <span class="toggle-dot {config.enabled ? 'translate-x-6' : 'translate-x-1'}"></span>
        </button>
      </div>
    </div>

    {#if config.enabled}
      <div class="card p-6 space-y-4">
        <div>
          <h2 class="text-lg font-medium text-[var(--ellmgate-text)]">Enforcement</h2>
          <p class="text-sm text-[var(--ellmgate-text-secondary)] mt-0.5">Choose whether the domain rules below block access, or only record what they would have blocked so you can check a new policy before switching it on.</p>
        </div>
        <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <button
            class="rounded-lg border-2 p-4 text-left transition-all {config.enforcement === 'enforce' ? 'border-[var(--primary)] bg-[color-mix(in_srgb,var(--primary)_8%,transparent)]' : 'border-[var(--ellmgate-border)] hover:border-[var(--ring)]'}"
            aria-pressed={config.enforcement === "enforce"}
            onclick={() => { config = { ...config, enforcement: "enforce" } }}
          >
            <div class="flex items-center gap-2 mb-1">
              <div class="text-sm font-semibold text-[var(--ellmgate-text)]">Enforce</div>
              {#if config.enforcement === "enforce"}
                <span class="badge badge-green">Active</span>
              {/if}
            </div>
            <p class="text-xs text-[var(--ellmgate-text-secondary)]">Blocked sites are refused and blocked search results are withheld. Each block is recorded in the activity log.</p>
          </button>
          <button
            class="rounded-lg border-2 p-4 text-left transition-all {config.enforcement === 'observe' ? 'border-[var(--primary)] bg-[color-mix(in_srgb,var(--primary)_8%,transparent)]' : 'border-[var(--ellmgate-border)] hover:border-[var(--ring)]'}"
            aria-pressed={config.enforcement === "observe"}
            onclick={() => { config = { ...config, enforcement: "observe" } }}
          >
            <div class="flex items-center gap-2 mb-1">
              <div class="text-sm font-semibold text-[var(--ellmgate-text)]">Observe only (log what would be blocked)</div>
              {#if config.enforcement === "observe"}
                <span class="badge badge-amber">Active</span>
              {/if}
            </div>
            <p class="text-xs text-[var(--ellmgate-text-secondary)]">Nothing is blocked by these domain rules. Each request they would have blocked is recorded as "Would block". Private network addresses, data loss prevention and rate limits are still enforced.</p>
          </button>
        </div>
        {#if config.enforcement === "observe"}
          <div class="alert-warning rounded-lg border px-4 py-3 text-sm">Observe only is on: agents can reach every site, including those your rules list as blocked. Switch back to Enforce once the activity log shows the policy behaves as you expect.</div>
        {/if}
        <div class="flex items-start justify-between gap-4 border-t border-[var(--ellmgate-border)] pt-4">
          <div>
            <div class="text-sm font-medium text-[var(--ellmgate-text)]">Record search terms in the activity log</div>
            <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-0.5">Off by default. When on, the text of each web search is stored with its activity entry for 90 days, after data loss prevention has scanned it. Search terms can reveal what people are working on or personal details, so turn this on only if your organisation's privacy policy allows it and your staff have been told.</p>
          </div>
          <Toggle
            checked={config.recordSearchTerms}
            label="Record search terms in the activity log"
            onchange={(checked) => { config = { ...config, recordSearchTerms: checked } }}
          />
        </div>
        <div class="border-t border-[var(--ellmgate-border)] pt-4 space-y-3">
          <div class="flex items-start justify-between gap-4">
            <div>
              <div class="text-sm font-medium text-[var(--ellmgate-text)]">Allow AI shell commands to reach local services</div>
              <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-0.5">On by default. Commands the AI runs can connect directly to services on the user's own computer, such as a local development server, database, cache or Docker. Traffic to the public internet still goes only through this policy. This setting matters only where the sandbox confines AI shell commands to the policy, which is macOS and Windows with the sandbox on and this policy set to Enforce.</p>
            </div>
            <Toggle
              checked={config.allowLocalServices}
              label="Allow AI shell commands to reach local services"
              onchange={(checked) => { config = { ...config, allowLocalServices: checked } }}
            />
          </div>
          <div class="rounded-lg border border-[var(--ellmgate-border)] bg-[var(--muted)] px-4 py-3 text-xs text-[var(--ellmgate-text-secondary)]">
            <span class="font-medium text-[var(--ellmgate-text)]">Risk while this is on:</span> a local service that forwards traffic, such as a Docker daemon, an SSH tunnel or a local proxy, can carry a command's traffic to the internet outside this policy. Turn it off for the strictest enforcement; local development servers, databases, Docker and test suites that use them then stop working inside AI shell commands. On Windows, turning it off stops the policy proxy relaying to the user's computer, but direct connections to local services remain possible.
          </div>
        </div>
      </div>
    {/if}

    <div class="card p-6 space-y-2" data-testid="search-index-summary">
      <h2 class="text-lg font-medium text-[var(--ellmgate-text)]">Search index</h2>
      <p class="text-sm text-[var(--ellmgate-text-secondary)]">Agents' web searches use your organisation's Ellmgate search index, which runs alongside your Ellmgate gateway and is managed by whoever operates this deployment. Searches and page fetches always run on the gateway server, never on users' machines, and every result is checked against this policy before an agent sees it. Provider-native search is never used, because providers cannot enforce these rules.</p>
    </div>

    {#if config.enabled}
      <div class="card p-6 space-y-4">
        <h2 class="text-lg font-medium text-[var(--ellmgate-text)]">Filtering Mode</h2>
        <div class="grid grid-cols-2 gap-4">
          <button
            class="rounded-lg border-2 p-4 text-left transition-all {config.mode === 'blocklist' ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/20' : 'border-[var(--ellmgate-border)] hover:border-slate-300 dark:hover:border-slate-600'}"
            onclick={() => { config = { ...config, mode: "blocklist" } }}
          >
            <div class="flex items-center gap-2 mb-1">
              <div class="text-sm font-semibold text-[var(--ellmgate-text)]">Blocklist</div>
              {#if config.mode === "blocklist"}
                <span class="badge badge-blue">Active</span>
              {/if}
            </div>
            <p class="text-xs text-[var(--ellmgate-text-secondary)]">Allow all websites except those specifically blocked. Best for most organizations.</p>
          </button>
          <button
            class="rounded-lg border-2 p-4 text-left transition-all {config.mode === 'allowlist' ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/20' : 'border-[var(--ellmgate-border)] hover:border-slate-300 dark:hover:border-slate-600'}"
            onclick={() => { config = { ...config, mode: "allowlist" } }}
          >
            <div class="flex items-center gap-2 mb-1">
              <div class="text-sm font-semibold text-[var(--ellmgate-text)]">Allowlist</div>
              {#if config.mode === "allowlist"}
                <span class="badge badge-blue">Active</span>
              {/if}
            </div>
            <p class="text-xs text-[var(--ellmgate-text-secondary)]">Block all websites except those specifically allowed. Strictest control.</p>
          </button>
        </div>
      </div>

      {#if config.mode === "blocklist"}
        <WebCategoriesCard
          selected={config.blockedCategories}
          onchange={(next) => { config = { ...config, blockedCategories: next } }}
        />

        <div class="card p-6 space-y-4">
          <h2 class="text-lg font-medium text-[var(--ellmgate-text)]">Custom Blocked Domains</h2>
          <p class="text-sm text-[var(--ellmgate-text-secondary)]">Add specific domains to block. Subdomains are automatically included (e.g. "example.com" also blocks "sub.example.com").</p>
          <div class="flex gap-2">
            <input
              type="text"
              bind:value={newBlockedDomain}
              placeholder="example.com"
              class="input-field flex-1"
              onkeydown={(e) => { if (e.key === "Enter") addBlockedDomain() }}
            />
            <button class="btn-secondary" onclick={addBlockedDomain}>Add</button>
          </div>
          {#if config.blockedDomains.length > 0}
            <div class="flex flex-wrap gap-2">
              {#each config.blockedDomains as domain}
                <span class="inline-flex items-center gap-1.5 rounded-full bg-red-100 dark:bg-red-900/30 px-3 py-1 text-sm text-red-700 dark:text-red-400">
                  {domain}
                  <button
                    class="hover:text-red-900 dark:hover:text-red-200"
                    aria-label="Remove domain"
                    onclick={() => removeBlockedDomain(domain)}
                  >
                    <X class="h-3.5 w-3.5" strokeWidth={2} />
                  </button>
                </span>
              {/each}
            </div>
          {/if}
        </div>
      {/if}

      <div class="card p-6 space-y-4">
        <h2 class="text-lg font-medium text-[var(--ellmgate-text)]">
          {config.mode === "allowlist" ? "Allowed Domains" : "Allowed Domains (Exceptions)"}
        </h2>
        <p class="text-sm text-[var(--ellmgate-text-secondary)]">
          {#if config.mode === "allowlist"}
            Only these domains can be accessed. All others are blocked.
          {:else}
            These domains are always allowed, even if they match a blocked category or custom rule.
          {/if}
        </p>
        <div class="flex gap-2">
          <input
            type="text"
            bind:value={newAllowedDomain}
            placeholder="docs.example.com"
            class="input-field flex-1"
            onkeydown={(e) => { if (e.key === "Enter") addAllowedDomain() }}
          />
          <button class="btn-secondary" onclick={addAllowedDomain}>Add</button>
        </div>
        {#if config.allowedDomains.length > 0}
          <div class="flex flex-wrap gap-2">
            {#each config.allowedDomains as domain}
              <span class="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 dark:bg-emerald-900/30 px-3 py-1 text-sm text-emerald-700 dark:text-emerald-400">
                {domain}
                <button
                  class="hover:text-emerald-900 dark:hover:text-emerald-200"
                  aria-label="Remove domain"
                  onclick={() => removeAllowedDomain(domain)}
                >
                  <X class="h-3.5 w-3.5" strokeWidth={2} />
                </button>
              </span>
            {/each}
          </div>
        {/if}
      </div>
    {/if}

    <div class="flex flex-wrap items-center justify-end gap-3">
      {#if dirty}
        <span class="alert alert-warning py-2" role="status">Unsaved changes — Save to apply</span>
      {/if}
      <button class="btn-primary" onclick={handleSave} disabled={saving}>
        {saving ? "Saving..." : "Save Policy"}
      </button>
    </div>

    {#if isAdmin}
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

      <ThreatFeedsCard />

      <SearchIndexHealthCard />

      <WebAccessActivity />
    {:else}
      <div class="card p-6">
        <h2 class="text-lg font-medium text-[var(--ellmgate-text)]">Test a domain, search index health and activity</h2>
        <p class="text-sm text-[var(--ellmgate-text-secondary)] mt-0.5">Only administrators can test a domain against the policy, see search index health and read the web access activity log.</p>
      </div>
    {/if}
  {/if}
</div>

<Sheet bind:open={showHelp} title="Configuring Web Search Policy" width="2xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-6 text-sm text-[var(--ellmgate-text)]">
      <p>
        Web Search Policy controls which domains agents can access when using web search and web fetch tools. Filtering is enforced transparently: blocked URLs fail with an error, and search results from blocked domains are removed automatically.
      </p>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Filtering Modes</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-2">
          <div><span class="badge badge-blue text-[10px]">Blocklist</span> Allow all websites except those explicitly blocked. Best for most organizations.</div>
          <div><span class="badge badge-red text-[10px]">Allowlist</span> Block all websites except those explicitly approved. Strictest control for regulated environments.</div>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Policy Sections</h3>
        <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
          <table class="w-full text-left text-sm">
            <thead class="bg-[var(--ellmgate-background)]">
              <tr>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)] w-[140px]">Section</th>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Description</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-[var(--ellmgate-border)]">
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Enable Policy</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Master toggle. When off, no domain filtering is applied regardless of lists configured.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Enforcement</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Enforce blocks what the rules deny. Observe only lets everything through and records each request the rules would have blocked.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Local services</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">On by default. Lets AI shell commands reach services on the user's own computer (development servers, databases, Docker) while public internet traffic still passes through this policy. A local service that forwards traffic can bypass the policy, so turn it off for the strictest enforcement. Applies on macOS and Windows with the sandbox on.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Activity</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Searches, fetches, shell egress and MCP tool checks, with hostnames only. Search terms appear only when recording is switched on. Kept for 90 days.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Blocked Categories</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Blocklist only. The Ellmgate category list that ships with each release. Categories marked Limited coverage list only well-known sites. Business services on the safety net are never blocked by a category.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Custom Blocked</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Blocklist only. Add specific domains to block beyond category lists.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Allowed Domains</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">In allowlist mode: the only accessible domains. In blocklist mode: exceptions that override category and custom blocks.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Domain Matching Rules</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-2 text-[var(--ellmgate-text-secondary)]">
          <ul class="space-y-1.5 list-disc list-inside">
            <li>Enter domains without protocol (e.g. <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">example.com</code>, not <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">https://…</code>)</li>
            <li>Suffix matching: <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">example.com</code> also blocks <code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">docs.example.com</code></li>
            <li><code class="text-xs bg-slate-100 dark:bg-slate-700 px-1 py-0.5 rounded font-mono">www.</code> prefix is treated as equivalent to the bare domain</li>
            <li>Allowed domains always take precedence over blocked rules (exceptions win)</li>
          </ul>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Blocked Categories</h3>
        <p class="text-[var(--ellmgate-text-secondary)] mb-2">Available in blocklist mode. Categories come from the Ellmgate category list bundled with this release and updated with each release:</p>
        <ul class="space-y-1.5 text-[var(--ellmgate-text-secondary)] list-disc list-inside">
          {#each CATEGORIES as category (category.id)}
            <li><span class="font-medium text-[var(--ellmgate-text)]">{category.label}</span>{category.limited ? " (limited coverage)" : ""}: {category.help}</li>
          {/each}
        </ul>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">How Developers Experience It</h3>
        <ul class="space-y-1.5 text-[var(--ellmgate-text-secondary)] list-disc list-inside">
          <li>Blocked URLs return an error when the agent tries to fetch a page</li>
          <li>Search results from blocked domains are silently filtered out</li>
          <li>In allowlist mode, only approved domains appear in results</li>
          <li>Developers do not need to configure anything; policy is enforced automatically</li>
        </ul>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Troubleshooting</h3>
        <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
          <table class="w-full text-left text-sm">
            <thead class="bg-[var(--ellmgate-background)]">
              <tr>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Symptom</th>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Resolution</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-[var(--ellmgate-border)]">
              <tr>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)] align-top">No search results</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">In allowlist mode, an empty allowed list blocks everything. Add trusted domains.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)] align-top">Site blocked unexpectedly</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Use Test a domain to see which rule matches. Add the site to allowed domains as an exception, and report a wrong category using the text Test a domain gives you.</td>
              </tr>
              <tr>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)] align-top">Policy not enforced</td>
                <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Ensure the master toggle is enabled and you clicked Save Policy. Changes apply on the next tool invocation.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="px-6 py-4 flex justify-end"><button class="btn-primary" onclick={() => { showHelp = false }}>Got it</button></div>
  {/snippet}
</Sheet>
