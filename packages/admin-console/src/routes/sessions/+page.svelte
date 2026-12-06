<script lang="ts">
  import { allPages } from "#lib/console-pages.ts"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { page } from "$app/state"
  import { onMount } from "svelte"
  import { CircleHelp, ShieldAlert } from "@lucide/svelte"
  import Sheet from "#lib/components/Sheet.svelte"
  import PageHeader from "#lib/components/PageHeader.svelte"
  import DataTable from "#lib/components/DataTable.svelte"
  import Tabs from "#lib/components/Tabs.svelte"
  import {
    PURPOSE_LABEL,
    STATUS_BADGE,
    STATUS_LABEL,
    audienceSummary,
    formatDateTime,
    type ExportSummaryView,
  } from "#lib/components/session-export/types.ts"
  import { exportListScopes } from "#lib/components/session-export/session-export-view.ts"

  type Scope = "mine" | "shared" | "all"

  let scope = $state<Scope>("mine")
  let exports = $state<ExportSummaryView[]>([])
  let loading = $state(true)
  let errorMessage = $state("")
  let isAdmin = $state(false)
  let showHelp = $state(false)

  const SCOPE_LABELS: Record<Scope, string> = { mine: "Mine", shared: "Shared with me", all: "All" }
  const tabs = $derived(exportListScopes(isAdmin).map((id) => ({ id, label: SCOPE_LABELS[id] })))

  async function load(target: Scope) {
    loading = true
    errorMessage = ""
    try {
      const response = await allPages(`/api/v1/session-exports?scope=${target}`)
      const body = await response.json()
      if (!response.ok) throw new Error(errorMessageOf(body, `Could not load session exports (${response.status})`))
      exports = body.data ?? []
    } catch (error) {
      exports = []
      errorMessage = error instanceof Error ? error.message : "Could not load session exports"
    } finally {
      loading = false
    }
  }

  onMount(async () => {
    try {
      const response = await consoleFetch("/api/v1/session-export-policy")
      if (response.ok) isAdmin = (await response.json()).data.viewer.isAdmin === true
    } catch {
      isAdmin = false
    }
  })

  $effect(() => {
    void load(scope)
  })

  const emptyMessages: Record<Scope, string> = {
    mine: "You have not shared any sessions. Use Share session in the desktop, terminal or VS Code app.",
    shared: "Nobody has shared a session with you yet.",
    all: "No session exports exist in this tenant.",
  }
</script>

<svelte:head>
  <title>Session Exports - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <PageHeader
    title="Session Exports"
    description="Sealed, read-only snapshots of sessions shared with a named audience for a limited time."
  >
    {#snippet actions()}
      <button class="icon-btn order-last" onclick={() => { showHelp = true }} aria-label="Help" title="How session exports work">
        <CircleHelp class="h-4 w-4" />
      </button>
      <button type="button" onclick={() => load(scope)} class="btn-secondary">Refresh</button>
    {/snippet}
  </PageHeader>

  <Tabs bind:value={scope} {tabs}>
    {#snippet children()}
      {#if errorMessage}
        <div class="alert-error text-sm mb-4" role="alert">{errorMessage}</div>
      {/if}
      <DataTable {loading} empty={exports.length === 0} emptyMessage={emptyMessages[scope]} columns={7} totalItems={exports.length}>
        {#snippet header()}
          <tr>
            <th>Title</th>
            <th>Owner</th>
            <th>Purpose</th>
            <th>Audience</th>
            <th>Status</th>
            <th>Expires</th>
            <th class="text-right">Messages</th>
          </tr>
        {/snippet}
        {#snippet children()}
          {#each exports as item (item.id)}
            <tr>
              <td class="max-w-[260px]">
                <a href={`/sessions/${item.id}`} class="font-medium text-[var(--ellmgate-text)] hover:underline truncate block" title={item.title}>
                  {item.title}
                </a>
                <div class="flex items-center gap-1.5 mt-0.5">
                  {#if item.tag}<span class="badge badge-blue">{item.tag}</span>{/if}
                  {#if item.injectionSuspected}
                    <span class="badge badge-amber inline-flex items-center gap-1" title="Contains text that looks like a prompt injection attempt">
                      <ShieldAlert class="h-3 w-3" /> Review
                    </span>
                  {/if}
                </div>
              </td>
              <td class="text-[var(--ellmgate-text-secondary)]">{item.owner?.email ?? "Removed user"}</td>
              <td><span class="badge badge-gray">{PURPOSE_LABEL[item.purpose]}</span></td>
              <td class="text-[var(--ellmgate-text-secondary)]">{audienceSummary(item.audience)}</td>
              <td>
                <span class={STATUS_BADGE[item.status]}>{STATUS_LABEL[item.status]}</span>
                {#if item.legalHold}<span class="badge badge-cyan ml-1">Legal hold</span>{/if}
              </td>
              <td class="text-[var(--ellmgate-text-secondary)] whitespace-nowrap">{formatDateTime(item.expiresAt)}</td>
              <td class="text-right tabular-nums text-[var(--ellmgate-text-secondary)]">{item.stats.messages}</td>
            </tr>
          {/each}
        {/snippet}
      </DataTable>
    {/snippet}
  </Tabs>
</div>

<Sheet bind:open={showHelp} title="Session Exports" width="2xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-6 text-sm text-[var(--ellmgate-text)]">
      <p>
        A session export is an immutable snapshot of a conversation that its owner shares with named colleagues, roles or
        departments for a limited time. The console seals the title and transcript with your tenant key and checks them
        for secrets before storing them. There are no public links.
      </p>
      <div>
        <h3 class="font-semibold mb-2">Tabs</h3>
        <ul class="space-y-1.5 list-disc list-inside text-[var(--ellmgate-text-secondary)]">
          <li><strong class="text-[var(--ellmgate-text)]">Mine</strong> lists everything you shared, including expired and revoked exports.</li>
          <li><strong class="text-[var(--ellmgate-text)]">Shared with me</strong> lists live exports whose audience includes you, your role or your department.</li>
          <li><strong class="text-[var(--ellmgate-text)]">All</strong> is for administrators and lists every export in the tenant.</li>
        </ul>
      </div>
      <div>
        <h3 class="font-semibold mb-2">Access</h3>
        <ul class="space-y-1.5 list-disc list-inside text-[var(--ellmgate-text-secondary)]">
          <li>Access is checked every time an export is opened, so removing someone from a role or department removes their access straight away.</li>
          <li>An export you cannot open looks the same as one that does not exist.</li>
          <li>When an export expires or is revoked, nobody can open its transcript. It is deleted 7 days later unless it is on legal hold.</li>
          <li>Administrators can open transcripts when the policy allows it. Each opening is recorded and the owner sees it in the access log.</li>
        </ul>
      </div>
      <div>
        <h3 class="font-semibold mb-2">Status and flags</h3>
        <ul class="space-y-1.5 list-disc list-inside text-[var(--ellmgate-text-secondary)]">
          <li><span class="badge badge-green">Live</span> can be opened by its audience until it expires.</li>
          <li><span class="badge badge-gray">Expired</span> and <span class="badge badge-red">Revoked</span> are closed to everyone.</li>
          <li><span class="badge badge-cyan">Legal hold</span> (Enterprise) keeps an export from deletion and purge.</li>
          <li><span class="badge badge-amber">Review</span> means the transcript contains text that looks like a prompt injection. Treat it as untrusted.</li>
        </ul>
      </div>
      <p class="text-[var(--ellmgate-text-secondary)]">
        Administrators set limits, audiences and secret handling under Settings, Session Exports.
      </p>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="px-6 py-4 flex justify-end"><button class="btn-primary" onclick={() => { showHelp = false }}>Got it</button></div>
  {/snippet}
</Sheet>
