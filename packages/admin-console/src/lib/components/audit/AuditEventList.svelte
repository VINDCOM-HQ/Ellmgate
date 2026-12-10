<script lang="ts">
  import { onMount, type Component } from "svelte"
  import { ChevronDown, ChevronRight, Filter, RotateCcw } from "@lucide/svelte"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { AUDIT_SOURCES, AUDIT_SOURCE_LABELS, type AuditSource } from "#lib/audit-source.ts"
  import { auditActionLabel, type AuditActorView } from "#lib/utils/audit-display.ts"
  import { EMPTY_AUDIT_LOG_FILTERS, auditLogListUrl, type AuditLogFilterForm } from "./audit-log-query.ts"
  import { auditChangeOf, changedFieldsText } from "./audit-change-view.ts"
  import { loadConsoleChangeView } from "#lib/enterprise-ui/loaders/console-changes.ts"

  interface AuditEntry {
    id: string
    actor: AuditActorView
    action: string
    resource: string
    resourceId: string | null
    ipAddress: string | null
    createdAt: string
    source: AuditSource
    details?: Record<string, unknown> | null
  }

  const PAGE_SIZE = 50
  const SOURCE_BADGE: Readonly<Record<AuditSource, string>> = {
    admin: "badge-blue",
    device: "badge-purple",
    gateway: "badge-green",
  }

  let { pageSize = PAGE_SIZE }: { pageSize?: number } = $props()

  let form = $state<AuditLogFilterForm>({ ...EMPTY_AUDIT_LOG_FILTERS })
  let applied = $state<AuditLogFilterForm>({ ...EMPTY_AUDIT_LOG_FILTERS })
  let entries = $state<AuditEntry[]>([])
  let nextCursor = $state<string | null>(null)
  let loading = $state(true)
  let failure = $state<string | null>(null)
  let ChangeDetail = $state<Component<{ auditId: string }> | null>(null)
  let expanded = $state<string | null>(null)

  function toggleChange(id: string) {
    expanded = expanded === id ? null : id
  }

  async function load(filters: AuditLogFilterForm, cursor: string | null) {
    loading = true
    failure = null
    try {
      const response = await consoleFetch(auditLogListUrl(filters, cursor, pageSize))
      const body = await response.json().catch(() => null)
      if (!response.ok) {
        failure = errorMessageOf(body, "The audit log could not be loaded")
        return
      }
      const page: AuditEntry[] = body?.data ?? []
      entries = cursor === null ? page : [...entries, ...page]
      nextCursor = body?.nextCursor ?? null
    } catch {
      failure = "The audit log could not be loaded"
    } finally {
      loading = false
    }
  }

  function applyFilters(event: SubmitEvent) {
    event.preventDefault()
    applied = { ...form }
    void load(applied, null)
  }

  function clearFilters() {
    form = { ...EMPTY_AUDIT_LOG_FILTERS }
    applied = { ...EMPTY_AUDIT_LOG_FILTERS }
    void load(applied, null)
  }

  onMount(() => {
    void load(applied, null)
    loadConsoleChangeView("change-detail").then(
      (view) => {
        ChangeDetail = view
      },
      () => {
        ChangeDetail = null
      },
    )
  })
</script>

<div class="space-y-4" data-testid="audit-event-list">
  <form class="card p-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-6 items-end" onsubmit={applyFilters}>
    <div class="space-y-1">
      <label class="text-xs font-medium text-[var(--ellmgate-text-secondary)]" for="audit-from">From</label>
      <input id="audit-from" class="input-field text-sm" type="datetime-local" bind:value={form.from} />
    </div>
    <div class="space-y-1">
      <label class="text-xs font-medium text-[var(--ellmgate-text-secondary)]" for="audit-to">To</label>
      <input id="audit-to" class="input-field text-sm" type="datetime-local" bind:value={form.to} />
    </div>
    <div class="space-y-1">
      <label class="text-xs font-medium text-[var(--ellmgate-text-secondary)]" for="audit-actor">Actor</label>
      <input
        id="audit-actor"
        class="input-field text-sm"
        type="text"
        maxlength="320"
        placeholder="Email or user ID"
        bind:value={form.actor}
      />
    </div>
    <div class="space-y-1">
      <label class="text-xs font-medium text-[var(--ellmgate-text-secondary)]" for="audit-action">Action</label>
      <input
        id="audit-action"
        class="input-field text-sm"
        type="text"
        maxlength="128"
        placeholder="Starts with, such as gateway.chat."
        bind:value={form.action}
      />
    </div>
    <div class="space-y-1">
      <label class="text-xs font-medium text-[var(--ellmgate-text-secondary)]" for="audit-source">Source</label>
      <select id="audit-source" class="select-field text-sm" bind:value={form.source}>
        <option value="">All sources</option>
        {#each AUDIT_SOURCES as source (source)}
          <option value={source}>{AUDIT_SOURCE_LABELS[source]}</option>
        {/each}
      </select>
    </div>
    <div class="flex gap-2">
      <button type="submit" class="btn-secondary text-sm" disabled={loading}>
        <Filter class="h-4 w-4" />
        Apply
      </button>
      <button type="button" class="btn-ghost text-sm" onclick={clearFilters} disabled={loading}>
        <RotateCcw class="h-4 w-4" />
        Clear
      </button>
    </div>
  </form>

  {#if failure}
    <div class="card p-4" role="alert">
      <p class="text-sm text-[var(--destructive)]">{failure}</p>
    </div>
  {/if}

  <div class="card overflow-x-auto">
    <table class="w-full text-left text-sm">
      <thead class="bg-[var(--ellmgate-background)]">
        <tr>
          <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-slate-500">Time</th>
          <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-slate-500">Actor</th>
          <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-slate-500">Source</th>
          <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-slate-500">Action</th>
          <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-slate-500">Resource</th>
          <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-slate-500">IP address</th>
        </tr>
      </thead>
      <tbody class="divide-y divide-[var(--ellmgate-border)]">
        {#each entries as entry (entry.id)}
          {@const change = auditChangeOf(entry.details)}
          <tr>
            <td class="px-4 py-2.5 tabular-nums text-[var(--ellmgate-text-secondary)]">
              {new Date(entry.createdAt).toLocaleString()}
            </td>
            <td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]" title={entry.actor.id ?? undefined}>
              {entry.actor.label}
            </td>
            <td class="px-4 py-2.5">
              <span class="badge {SOURCE_BADGE[entry.source]}">{AUDIT_SOURCE_LABELS[entry.source]}</span>
            </td>
            <td class="px-4 py-2.5 text-[var(--ellmgate-text)]">
              {#if auditActionLabel(entry.action)}
                <span class="block">{auditActionLabel(entry.action)}</span>
                <span class="block font-mono text-xs text-[var(--ellmgate-text-secondary)]">{entry.action}</span>
              {:else}
                <span class="font-mono text-xs">{entry.action}</span>
              {/if}
            </td>
            <td class="px-4 py-2.5 text-[var(--ellmgate-text)]">
              {entry.resource}{entry.resourceId ? ` / ${entry.resourceId.slice(0, 8)}...` : ""}
              {#if change}
                <span class="mt-1 block text-xs text-[var(--ellmgate-text-secondary)]" data-testid="audit-changed-fields">
                  {changedFieldsText(change)}
                </span>
                {#if change.masked.size > 0}
                  <span class="block text-xs text-[var(--ellmgate-text-secondary)]">
                    Values never recorded for {[...change.masked].join(", ")}
                  </span>
                {/if}
                {#if ChangeDetail && change.valuesRecorded}
                  <button
                    type="button"
                    class="btn-ghost mt-1 px-0 text-xs"
                    aria-expanded={expanded === entry.id}
                    onclick={() => toggleChange(entry.id)}
                  >
                    {#if expanded === entry.id}
                      <ChevronDown class="h-3.5 w-3.5" />
                    {:else}
                      <ChevronRight class="h-3.5 w-3.5" />
                    {/if}
                    Before and after
                  </button>
                {/if}
              {/if}
            </td>
            <td class="px-4 py-2.5 font-mono text-xs text-[var(--ellmgate-text-secondary)]">{entry.ipAddress ?? "--"}</td>
          </tr>
          {#if ChangeDetail && expanded === entry.id}
            <tr data-testid="audit-change-detail">
              <td colspan="6" class="bg-[var(--ellmgate-background)] px-4 py-3">
                <ChangeDetail auditId={entry.id} />
              </td>
            </tr>
          {/if}
        {/each}
      </tbody>
    </table>
    {#if loading && entries.length === 0}
      <p class="px-4 py-6 text-sm text-[var(--ellmgate-text-secondary)]" role="status">Loading audit events...</p>
    {:else if entries.length === 0 && !failure}
      <p class="px-4 py-6 text-sm text-[var(--ellmgate-text-secondary)]">No audit events match these filters.</p>
    {/if}
  </div>

  {#if nextCursor}
    <div class="flex justify-center">
      <button type="button" class="btn-secondary text-sm" onclick={() => load(applied, nextCursor)} disabled={loading}>
        {loading ? "Loading..." : "Load older events"}
      </button>
    </div>
  {/if}
</div>
